package backup

import (
	"context"
	"errors"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

type destinoFalso struct {
	objetos    map[string]string
	erroGravar error
}

func (d *destinoFalso) Existe(_ context.Context, nome string) (bool, error) {
	_, tem := d.objetos[nome]
	return tem, nil
}

func (d *destinoFalso) Gravar(_ context.Context, nome, arquivo string) error {
	if d.erroGravar != nil {
		return d.erroGravar
	}
	conteudo, err := os.ReadFile(arquivo)
	d.objetos[nome] = string(conteudo)
	return err
}

func (d *destinoFalso) Listar(context.Context) ([]string, error) {
	var nomes []string
	for nome := range d.objetos {
		nomes = append(nomes, nome)
	}
	return nomes, nil
}

func (d *destinoFalso) Remover(_ context.Context, nome string) error {
	delete(d.objetos, nome)
	return nil
}

func (d *destinoFalso) exigir(t *testing.T, quer ...string) {
	t.Helper()
	nomes, _ := d.Listar(t.Context())
	slices.Sort(nomes)
	slices.Sort(quer)
	if !slices.Equal(nomes, quer) {
		t.Fatalf("cópias = %v, quer %v", nomes, quer)
	}
}

var dia = time.Date(2027, time.March, 31, 0, 1, 0, 0, time.UTC)

func TestUmaCopiaPorDia(t *testing.T) {
	d := &destinoFalso{objetos: map[string]string{}}
	copias := 0
	s := &Servico{destino: d, copiar: func(_ context.Context, arquivo string) error {
		copias++
		return os.WriteFile(arquivo, []byte("banco"), 0o600)
	}}
	for i, quer := range []bool{true, false} {
		feita, err := s.Executar(t.Context(), dia.Add(time.Duration(i)*time.Hour))
		if err != nil || feita != quer {
			t.Fatalf("execução %d = %v, %v; quer %v", i, feita, err, quer)
		}
	}
	if copias != 1 || d.objetos["siena-2027-03-31.dump"] != "banco" {
		t.Fatalf("cópias = %d, objetos = %v", copias, d.objetos)
	}
	if feita, err := s.Executar(t.Context(), dia.AddDate(0, 0, 1)); err != nil || !feita {
		t.Fatalf("dia seguinte = %v, %v", feita, err)
	}
	d.exigir(t, "siena-2027-03-31.dump", "siena-2027-04-01.dump")
}

func TestApagaSoCopiasComMaisDe30Dias(t *testing.T) {
	d := &destinoFalso{objetos: map[string]string{
		"siena-2027-02-28.dump": "", // 31 dias
		"siena-2027-03-01.dump": "", // 30 dias
		"siena-manual.dump":     "",
		"outra-coisa.txt":       "",
	}}
	s := &Servico{destino: d, copiar: func(_ context.Context, arquivo string) error { return os.WriteFile(arquivo, nil, 0o600) }}
	if _, err := s.Executar(t.Context(), dia); err != nil {
		t.Fatal(err)
	}
	d.exigir(t, "siena-2027-03-01.dump", "siena-2027-03-31.dump", "siena-manual.dump", "outra-coisa.txt")
}

func TestFalhaNaoApagaNadaNemGravaCopiaParcial(t *testing.T) {
	for nome, preparar := range map[string]func(*Servico, *destinoFalso){
		"pg_dump": func(s *Servico, _ *destinoFalso) {
			s.copiar = func(_ context.Context, arquivo string) error {
				_ = os.WriteFile(arquivo, []byte("metade"), 0o600)
				return errors.New("interrompido")
			}
		},
		"envio": func(_ *Servico, d *destinoFalso) { d.erroGravar = errors.New("fora do ar") },
	} {
		t.Run(nome, func(t *testing.T) {
			d := &destinoFalso{objetos: map[string]string{"siena-2026-01-01.dump": ""}}
			s := &Servico{destino: d, copiar: func(_ context.Context, arquivo string) error { return os.WriteFile(arquivo, nil, 0o600) }}
			preparar(s, d)
			if feita, err := s.Executar(t.Context(), dia); err == nil || feita {
				t.Fatalf("execução = %v, %v; quer erro", feita, err)
			}
			d.exigir(t, "siena-2026-01-01.dump")
		})
	}
}

func TestNovoServico(t *testing.T) {
	s3 := financeiro.ConfiguracaoS3{Endpoint: "https://s3.exemplo", Bucket: financeiro.BucketDosComprovantes, ChaveAcesso: "a", ChaveSecreta: "b"}
	for _, caso := range []struct {
		nome, bucket string
		cfg          financeiro.ConfiguracaoS3
		ligado, erro bool
	}{
		{"sem bucket fica desligado", "", s3, false, false},
		{"com bucket próprio liga", "siena-backup", s3, true, false},
		{"sem S3 é erro", "siena-backup", financeiro.ConfiguracaoS3{}, false, true},
		{"bucket dos comprovantes é erro", financeiro.BucketDosComprovantes, s3, false, true},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			s, err := NovoServico(caso.cfg, caso.bucket, "postgres://u:s@h/b")
			if (s != nil) != caso.ligado || (err != nil) != caso.erro {
				t.Fatalf("serviço = %v, erro = %v", s != nil, err)
			}
		})
	}
	if feita, err := (*Servico)(nil).Executar(t.Context(), dia); feita || err != nil {
		t.Fatalf("desligado = %v, %v", feita, err)
	}
}

func TestSepararSenha(t *testing.T) {
	endereco, senha := separarSenha("postgres://siena:p%40ss@banco:5432/siena?sslmode=require")
	if endereco != "postgres://siena@banco:5432/siena?sslmode=require" || senha != "p@ss" {
		t.Fatalf("endereço = %q, senha separada = %v", endereco, senha == "p@ss")
	}
}
