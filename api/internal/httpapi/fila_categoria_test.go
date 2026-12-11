package httpapi_test

// Testes do requisito "Filtro da fila pendente por categoria" (spec
// gestao-de-cadastros) e de D6 do design: o recorte opcional de B02 sobre o
// PostgreSQL descartável do teste, preservando a fila sem filtro e a área de
// gestão de recusados.
//
// O contrato mínimo usado aqui e esperado de 6.2 é:
//
//   - GET /api/admin/cadastros aceita ?category_id=<id do catálogo> junto do
//     recorte de status. Com status=pending_approval devolve somente as contas
//     athlete/pending_approval cuja categoria declarada atual da ficha é a
//     informada, no mesmo envelope {"filter","total","registrations"} e na
//     mesma ordem da análise (mais antiga primeiro);
//   - sem status, o recorte padrão continua pending_approval e o category_id
//     opcional se aplica a ele;
//   - sem category_id a consulta de pendentes continua devolvendo todos os
//     pendentes, como B02 já fazia;
//   - categoria fora do catálogo responde 422 "invalid_category", sem devolver
//     uma lista diferente da pedida (o 422 é o mesmo formato de erro das
//     decisões para uma categoria inexistente);
//   - ?status=rejected continua sendo a área de gestão de recusados, com as
//     contas rejected e o motivo de cada uma, sem estados finais diferentes.
//
// O ambiente parte da fila real de B02 e acrescenta uma pendência em cada
// categoria que ainda não tinha, para o filtro ser distinguível da lista
// completa. Todo dado é sintético e isolado no banco descartável do teste.
//
// A suíte compila contra a base atual porque só usa rotas e símbolos
// existentes. Antes de 6.2 o category_id é ignorado e a fila devolve todos os
// pendentes, que é a falha funcional esperada do gate.

import (
	"net/http"
	"slices"
	"testing"
)

// ambienteDaFilaPorCategoria é a fila de B02 com uma pendência em cada uma das
// quatro categorias do catálogo.
type ambienteDaFilaPorCategoria struct {
	*ambienteDaFila
	pendenteMascComp contaSintetica
	pendenteMascBase contaSintetica
}

func novoAmbienteDaFilaPorCategoria(t *testing.T) *ambienteDaFilaPorCategoria {
	t.Helper()

	a := novaFilaB02(t)
	return &ambienteDaFilaPorCategoria{
		ambienteDaFila: a,
		pendenteMascComp: criarCadastroSintetico(t, a.pool, cadastroSintetico{
			email:      "fila.categoria.masc.comp@siena.invalid",
			nome:       "Pendente Masculino Competição",
			nascimento: "2002-01-30",
			posicao:    "Ponteiro",
			categoria:  "masc_comp",
			status:     "pending_approval",
		}),
		pendenteMascBase: criarCadastroSintetico(t, a.pool, cadastroSintetico{
			email:      "fila.categoria.masc.base@siena.invalid",
			nome:       "Pendente Masculino Base",
			nascimento: "2008-05-14",
			posicao:    "Levantador",
			categoria:  "masc_base",
			status:     "pending_approval",
		}),
	}
}

// idsDaFila devolve os identificadores na ordem em que a fila os apresentou.
func idsDaFila(fila filaB02) []string {
	ids := make([]string, 0, len(fila.Cadastros))
	for _, cadastro := range fila.Cadastros {
		ids = append(ids, cadastro.UsuarioID)
	}
	return ids
}

func TestFilaB02FiltroPorCategoria(t *testing.T) {
	a := novoAmbienteDaFilaPorCategoria(t)
	admin := a.entrar(t, "fila.admin@siena.invalid")

	// A fila sem filtro continua devolvendo todos os pendentes, inclusive os
	// das quatro categorias, e nada além deles.
	pendentes := []string{a.antigo.ID, a.recente.UsuarioID, a.pendenteMascComp.ID, a.pendenteMascBase.ID}
	for _, caminho := range []string{
		caminhoDaFilaB02,
		caminhoDaFilaB02 + "?status=pending_approval",
	} {
		t.Run("Sem filtro "+caminho, func(t *testing.T) {
			fila, corpo := a.lerFila(t, caminho, admin)
			if fila.Filtro != "pending_approval" {
				t.Errorf("filter = %q, quer pending_approval", fila.Filtro)
			}
			if fila.Total != len(pendentes) {
				t.Errorf("total = %d, quer %d (corpo: %s)", fila.Total, len(pendentes), corpo)
			}
			ids := idsDaFila(fila)
			for _, id := range pendentes {
				if !slices.Contains(ids, id) {
					t.Errorf("a fila sem filtro não trouxe %q: %v", id, ids)
				}
			}
			if slices.Contains(ids, a.ativo.ID) || slices.Contains(ids, a.recusado.ID) || slices.Contains(ids, a.admin.ID) {
				t.Errorf("a fila sem filtro trouxe conta fora de pending_approval: %v", ids)
			}
		})
	}

	// Cada categoria recorta só a própria pendência, com e sem o status
	// explícito, e o envelope informa o status pedido.
	casos := []struct {
		categoria string
		usuarioID string
	}{
		{"fem_base", a.antigo.ID},
		{"fem_comp", a.recente.UsuarioID},
		{"masc_comp", a.pendenteMascComp.ID},
		{"masc_base", a.pendenteMascBase.ID},
	}
	for _, caso := range casos {
		t.Run("Categoria "+caso.categoria, func(t *testing.T) {
			for _, caminho := range []string{
				caminhoDaFilaB02 + "?status=pending_approval&category_id=" + caso.categoria,
				caminhoDaFilaB02 + "?category_id=" + caso.categoria,
			} {
				t.Run(caminho, func(t *testing.T) {
					fila, corpo := a.lerFila(t, caminho, admin)
					if fila.Filtro != "pending_approval" {
						t.Errorf("filter = %q, quer pending_approval (corpo: %s)", fila.Filtro, corpo)
					}
					if fila.Total != 1 || len(fila.Cadastros) != 1 {
						t.Fatalf("fila de %s = %d itens, quer só %q (corpo: %s)",
							caso.categoria, len(fila.Cadastros), caso.usuarioID, corpo)
					}
					cadastro := fila.Cadastros[0]
					if cadastro.UsuarioID != caso.usuarioID {
						t.Errorf("user_id = %q, quer %q", cadastro.UsuarioID, caso.usuarioID)
					}
					if cadastro.CategoriaID != caso.categoria {
						t.Errorf("category_id = %q, quer %q", cadastro.CategoriaID, caso.categoria)
					}
					if cadastro.Status != "pending_approval" {
						t.Errorf("status = %q, quer pending_approval", cadastro.Status)
					}
				})
			}
		})
	}

	// Os quatro recortes juntos devolvem exatamente a fila sem filtro.
	recortados := make([]string, 0, len(pendentes))
	for _, caso := range casos {
		fila, _ := a.lerFila(t, caminhoDaFilaB02+"?status=pending_approval&category_id="+caso.categoria, admin)
		recortados = append(recortados, idsDaFila(fila)...)
	}
	slices.Sort(recortados)
	esperados := slices.Clone(pendentes)
	slices.Sort(esperados)
	if !slices.Equal(recortados, esperados) {
		t.Errorf("união dos recortes = %v, quer %v", recortados, esperados)
	}

	// Categoria fora do catálogo é recusada em vez de virar uma lista
	// diferente da pedida.
	resp := buscar(t, a.servidor, caminhoDaFilaB02+"?status=pending_approval&category_id=juvenil", admin)
	exigirErroDoCadastro(t, resp, http.StatusUnprocessableEntity, "invalid_category")

	t.Run("Categoria explicitamente vazia", func(t *testing.T) {
		for _, valor := range []string{"", "%20"} {
			resp := buscar(t, a.servidor, caminhoDaFilaB02+"?category_id="+valor, admin)
			exigirErroDoCadastro(t, resp, http.StatusUnprocessableEntity, "invalid_category")
		}
	})
}

func TestFilaB02GestaoDeRecusadosPreservada(t *testing.T) {
	a := novoAmbienteDaFilaPorCategoria(t)
	admin := a.entrar(t, "fila.admin@siena.invalid")

	recusados, corpo := a.lerFila(t, caminhoDosRecusados, admin)
	if recusados.Filtro != "rejected" {
		t.Errorf("filter = %q, quer rejected (corpo: %s)", recusados.Filtro, corpo)
	}
	if recusados.Total != 1 || len(recusados.Cadastros) != 1 {
		t.Fatalf("gestão de recusados = %d itens, quer só a conta recusada (corpo: %s)",
			len(recusados.Cadastros), corpo)
	}
	if recusados.Cadastros[0].UsuarioID != a.recusado.ID {
		t.Errorf("user_id = %q, quer %q", recusados.Cadastros[0].UsuarioID, a.recusado.ID)
	}
	if recusados.Cadastros[0].Status != "rejected" {
		t.Errorf("status = %q, quer rejected", recusados.Cadastros[0].Status)
	}

	// A fila de pendências continua sem estados finais depois da consulta da
	// área de recusados.
	pendentes, corpoPendentes := a.lerFila(t, caminhoDaFilaB02, admin)
	if pendentes.Total != 4 {
		t.Errorf("fila de pendentes = %d itens, quer 4 (corpo: %s)", pendentes.Total, corpoPendentes)
	}
	if slices.Contains(idsDaFila(pendentes), a.recusado.ID) {
		t.Error("a fila de pendências incluiu a conta recusada")
	}
}
