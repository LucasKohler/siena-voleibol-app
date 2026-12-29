package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"os"

	"github.com/jackc/pgx/v5"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/agenda"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/clube"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/perfil"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/treinos"
)

// Caminhos da sessão expostos ao Next: a consulta do estado decide a etapa do
// usuário e o logout encerra só a sessão do pedido.
const (
	caminhoDaSessao = "/api/auth/session"
	caminhoDoLogout = "/api/auth/logout"
)

// NovoRoteadorComSessao monta as rotas da API com as rotas de sessão do SCS
// ligadas ao roteador real, preservando a saúde e o formato de erro.
func NovoRoteadorComSessao(
	log *slog.Logger,
	pronto func(context.Context) error,
	sessoes *autenticacao.Sessoes,
	opcoes ...OpcaoDoRoteador,
) http.Handler {
	opcoesDoRoteador := &opcoesDoRoteador{}
	for _, opcao := range opcoes {
		if opcao != nil {
			opcao(opcoesDoRoteador)
		}
	}
	mux := novoMux(pronto)
	if opcoesDoRoteador.despertar != nil {
		mux.HandleFunc(caminhoDoSono, consultarSono(opcoesDoRoteador.despertar))
	}
	// O serviço de cadastro usa o mesmo pool das sessões e atende tanto as
	// rotas de A03–A05 quanto a retirada do recibo no logout. O serviço de push
	// lê o trio VAPID do ambiente no momento da construção; sem ele o canal
	// fica indisponível e as demais rotas seguem funcionando.
	servicoDeCadastro := cadastro.NovoServico(sessoes.Pool())
	servicoDePush := novoServicoDePushComTransporte(sessoes, opcoesDoRoteador.transporteDePush)

	mux.Handle("GET "+caminhoDaSessao, privada(sessoes.Carregar(consultarSessao(sessoes))))
	mux.Handle("POST "+caminhoDoLogin, privada(protegerOrigem(sessoes, sessoes.Carregar(entrarPorSenha(sessoes)))))
	mux.Handle("POST "+caminhoDoLogout, privada(protegerOrigem(sessoes, sessoes.Carregar(encerrarSessao(sessoes, servicoDeCadastro, servicoDePush)))))
	// O início do Google é uma mutação e exige a origem do app antes de emitir
	// o cookie do fluxo; o retorno é um GET de navegação do provedor e usa só o
	// vínculo guardado na sessão.
	mux.Handle("POST "+caminhoDoInicioGoogle, privada(protegerOrigem(sessoes, sessoes.Carregar(iniciarGoogle(sessoes)))))
	mux.Handle("GET "+autenticacao.CaminhoGoogleRetorno, privada(sessoes.Carregar(retornarGoogle(sessoes))))

	// Cadastro A03–A05: as mutações exigem a origem do app e as consultas
	// mantêm o rascunho privado.
	mux.Handle("POST "+caminhoDoCadastroAcesso, privada(protegerOrigem(sessoes, sessoes.Carregar(iniciarCadastroAcesso(sessoes, servicoDeCadastro)))))
	mux.Handle("GET "+caminhoDoCadastroRascunho, privada(sessoes.Carregar(consultarRascunhoCadastro(sessoes))))
	mux.Handle("POST "+caminhoDoCadastroDados, privada(protegerOrigem(sessoes, sessoes.Carregar(salvarDadosCadastro(sessoes)))))
	mux.Handle("GET "+caminhoDoCadastroCategorias, privada(sessoes.Carregar(listarCategoriasCadastro(servicoDeCadastro))))
	mux.Handle("POST "+caminhoDoCadastroCategoria, privada(protegerOrigem(sessoes, sessoes.Carregar(confirmarCadastroCategoria(sessoes, servicoDeCadastro)))))

	// A06 e a correção de categoria do atleta pendente. A leitura do resumo é
	// privada; a correção é uma mutação e exige a origem do app. O POST de A05
	// continua sendo o único caminho que cria a pendência.
	mux.Handle("GET "+caminhoDaEmAnalise, privada(sessoes.Carregar(consultarEmAnalise(sessoes, servicoDeCadastro))))
	mux.Handle("PUT "+caminhoDoCadastroCategoria, privada(protegerOrigem(sessoes, sessoes.Carregar(corrigirCategoriaPendente(sessoes, servicoDeCadastro)))))

	// B02: a fila administrativa de cadastros pendentes e as decisões de
	// revisão. Tudo reutiliza a autorização administrativa de 3.2; as mutações
	// exigem a origem do app e o identificador do caminho é o do cadastro.
	mux.Handle("GET "+caminhoDaFilaDeCadastros, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarFilaDeCadastros(servicoDeCadastro)))))
	mux.Handle("POST "+caminhoDaAprovacaoDoCadastro, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, aprovarCadastro(servicoDeCadastro))))))
	mux.Handle("PUT "+caminhoDaReclassificacaoDoCadastro, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, reclassificarCadastro(servicoDeCadastro))))))
	mux.Handle("POST "+caminhoDaRecusaDoCadastro, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, recusarCadastro(servicoDeCadastro))))))
	mux.Handle("POST "+caminhoDaLiberacaoDoCadastro, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, liberarCadastro(servicoDeCadastro))))))

	// B01: a visão agregada do painel. É uma leitura privada, reservada ao
	// admin ativo e montada sobre o mesmo catálogo e as mesmas fichas de B02,
	// para o badge e o atalho da fila concordarem com as decisões.
	mux.Handle("GET "+caminhoDoPainelB01, privada(sessoes.Carregar(ExigirAdmin(sessoes, consultarPainelB01(servicoDeCadastro)))))

	// A07/A08: a Home da categoria aprovada. A leitura é privada e reservada
	// ao atleta ativo; o recorte sai da ficha da sessão, nunca do pedido.
	consultaDePerfil := perfil.NovaConsulta(sessoes.Pool())
	mux.Handle("GET "+caminhoDoInicio, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarInicio(sessoes, consultaDePerfil)))))

	// A13/A14 e Home: o próximo treino, a faixa civil da semana e o detalhe do
	// atleta saem da categoria da própria ficha. As leituras são privadas e
	// reservadas ao atleta ativo.
	servicoDeTreinos := treinos.NovoServicoComRelogio(sessoes.Pool(), opcoesDoRoteador.relogio)
	mux.Handle("GET "+caminhoDoProximoTreino, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarProximoTreino(sessoes, servicoDeTreinos)))))
	mux.Handle("GET "+caminhoDosTreinosDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarTreinosDoAtleta(sessoes, servicoDeTreinos)))))
	mux.Handle("GET "+caminhoDosTreinosDoAtleta+"/{id}", privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarTreinoDoAtleta(sessoes, servicoDeTreinos)))))
	mux.Handle("PUT "+caminhoDosTreinosDoAtleta+"/{id}/resposta", privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAtletaAtivo(sessoes, responderTreino(sessoes, servicoDeTreinos))))))
	// B03: a lista e o detalhe são privados e reservados ao admin ativo; a
	// criação e a edição exigem a origem do app antes da sessão.
	mux.Handle("GET "+caminhoDosTreinosDoAdmin, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarTreinosDoAdmin(sessoes, servicoDeTreinos)))))
	mux.Handle("POST "+caminhoDosTreinosDoAdmin, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, criarTreino(sessoes, servicoDeTreinos))))))
	mux.Handle("GET "+caminhoDosTreinosDoAdmin+"/{id}", privada(sessoes.Carregar(ExigirAdmin(sessoes, consultarTreinoDoAdmin(sessoes, servicoDeTreinos)))))
	mux.Handle("PATCH "+caminhoDosTreinosDoAdmin+"/{id}", privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, editarTreino(sessoes, servicoDeTreinos))))))
	mux.Handle("POST "+caminhoDoLembreteManual, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, enviarLembreteManual(sessoes, servicoDeTreinos))))))

	// B08: a gestão de eventos do clube do admin ativo. A listagem e o
	// detalhe são privados; a publicação, a edição e o cancelamento exigem
	// a origem do app antes da sessão, como nas demais mutações. O serviço
	// revalida a conta e a versão da sessão na visão ou na transação.
	servicoDeAgenda := agenda.NovoServicoComRelogio(sessoes.Pool(), opcoesDoRoteador.relogio)
	mux.Handle("GET "+caminhoDosEventosDoAdminAgenda, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarEventosDoAdminAgenda(sessoes, servicoDeAgenda)))))
	mux.Handle("POST "+caminhoDosEventosDoAdminAgenda, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, criarEventoDoAdminAgenda(sessoes, servicoDeAgenda))))))
	mux.Handle("GET "+caminhoDoEventoDoAdminAgenda, privada(sessoes.Carregar(ExigirAdmin(sessoes, consultarEventoDoAdminAgenda(sessoes, servicoDeAgenda)))))
	mux.Handle("PATCH "+caminhoDoEventoDoAdminAgenda, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, editarEventoDoAdminAgenda(sessoes, servicoDeAgenda))))))
	mux.Handle("POST "+caminhoDoCancelamentoDoAdminAgenda, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, cancelarEventoDoAdminAgenda(sessoes, servicoDeAgenda))))))

	// A09/A10 e o card Agenda da Home: o calendário mensal unificado, os
	// próximos itens, o detalhe do evento e os aniversários são leituras
	// privadas reservadas ao atleta ativo, recortadas pela categoria da
	// ficha da sessão no serviço, sobre o mesmo instantâneo das três
	// fontes. A projeção legada de etapas segue na rota de ligas abaixo,
	// com a mesma sessão.
	mux.Handle("GET "+caminhoDosItensDaAgendaDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarItensDaAgendaDoAtleta(sessoes, servicoDeAgenda)))))
	mux.Handle("GET "+caminhoDosProximosDaAgendaDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarProximosDaAgendaDoAtleta(sessoes, servicoDeAgenda)))))
	mux.Handle("GET "+caminhoDoEventoDaAgendaDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarEventoDaAgendaDoAtleta(sessoes, servicoDeAgenda)))))
	mux.Handle("GET "+caminhoDosAniversariosDaAgendaDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarAniversariosDaAgendaDoAtleta(sessoes, servicoDeAgenda)))))

	// B04/A15/A17: etapas e disponibilidade por categoria. O admin seleciona a
	// categoria nas leituras e escritas; o atleta só enxerga a da própria ficha.
	// As mutações exigem a origem do app antes da sessão, como nos treinos.
	servicoDeLigas := ligas.NovoServicoComRelogio(sessoes.Pool(), opcoesDoRoteador.relogio)
	mux.Handle("GET "+caminhoDasEtapasDoAdmin, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarEtapasDoAdmin(sessoes, servicoDeLigas)))))
	mux.Handle("POST "+caminhoDasEtapasDoAdmin, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, criarEtapa(sessoes, servicoDeLigas))))))
	mux.Handle("GET "+caminhoDasEtapasDoAdmin+"/{id}", privada(sessoes.Carregar(ExigirAdmin(sessoes, consultarEtapaDoAdmin(sessoes, servicoDeLigas)))))
	mux.Handle("PATCH "+caminhoDasEtapasDoAdmin+"/{id}", privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, editarEtapa(sessoes, servicoDeLigas))))))
	mux.Handle("POST "+caminhoDasEtapasDoAdmin+"/{id}/cancelamento", privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, cancelarEtapa(sessoes, servicoDeLigas))))))
	mux.Handle("GET "+caminhoDasEtapasDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarEtapasDoAtleta(sessoes, servicoDeLigas)))))
	mux.Handle("GET "+caminhoDasEtapasDoAtleta+"/{id}", privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarEtapaDoAtleta(sessoes, servicoDeLigas)))))
	mux.Handle("PUT "+caminhoDasEtapasDoAtleta+"/{id}/disponibilidade", privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAtletaAtivo(sessoes, responderDisponibilidadeDaEtapa(sessoes, servicoDeLigas))))))
	// B05/A16 e agenda: a montagem e a publicação são do admin ativo, com a
	// publicação exigindo a origem do app; a lista e a agenda são do atleta
	// ativo, recortadas pela categoria da sessão no serviço.
	mux.Handle("GET "+caminhoDasEtapasDoAdmin+"/{id}/candidatos", privada(sessoes.Carregar(ExigirAdmin(sessoes, listarCandidatosDaEtapa(sessoes, servicoDeLigas)))))
	mux.Handle("POST "+caminhoDasEtapasDoAdmin+"/{id}/publicacao", privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, publicarEtapa(sessoes, servicoDeLigas))))))
	mux.Handle("GET "+caminhoDasEtapasDoAtleta+"/{id}/lista", privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarListaDaEtapa(sessoes, servicoDeLigas)))))
	mux.Handle("GET "+caminhoDaAgendaDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarAgendaDoAtleta(sessoes, servicoDeLigas)))))

	// B07: publicar cobranças. A mutação exige a origem do app e o admin
	// ativo; a categoria do corpo é o alvo e o escopo financeiro do admin é
	// conferido no servidor, na transação do lote (o seletor de B01 é só
	// filtro, jamais autorização). O aviso charge_created sai na mesma
	// transação e o Web Push só depois do commit.
	// O storage dos comprovantes é montado no bootstrap do roteador: com
	// ComConfiguracaoS3 vale a configuração lida pelo config.Load; sem a
	// opção, o contrato S3_* é lido do ambiente na montagem, como o serviço
	// de push. Sem S3_* completo (ou malformado) o armazenamento fica nil e
	// só o envio de comprovante responde 500 — nenhuma outra rota muda.
	var armazenamento *financeiro.Armazenamento
	if opcoesDoRoteador.configuracaoS3 != nil {
		armazenamento, _ = financeiro.NovoArmazenamento(*opcoesDoRoteador.configuracaoS3)
	} else {
		armazenamento, _ = financeiro.NovoArmazenamentoDoAmbiente(os.Getenv)
	}
	servicoFinanceiro := financeiro.NovoServicoComRelogio(sessoes.Pool(), servicoDePush, armazenamento, opcoesDoRoteador.relogio)
	mux.Handle("POST "+caminhoDasCobrancasDoAdmin, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, criarCobranca(sessoes, servicoFinanceiro))))))

	// B07/A11/A12/B06: as consultas financeiras de leitura. São GETs privados
	// sem Origin, como as demais leituras: a seleção de destinatários e a
	// listagem administrativa por categoria usam ExigirAdmin e o escopo
	// financeiro da categoria pedida; a lista e o detalhe do atleta usam
	// ExigirAtletaAtivo e o recorte sai da sessão. Os serviços revalidam
	// conta, versão da sessão e escopo/posse a cada pedido, dentro da
	// transação de leitura.
	mux.Handle("GET "+caminhoDasCobrancasFinanceirasDoAdmin, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarCobrancasFinanceirasDoAdmin(servicoFinanceiro)))))
	mux.Handle("GET "+caminhoDosDestinatariosDasCobrancasDoAdmin, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarDestinatariosDasCobrancas(servicoFinanceiro)))))
	mux.Handle("GET "+caminhoDasCobrancasConsultadasDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarCobrancasDoAtleta(sessoes, servicoFinanceiro)))))
	mux.Handle("GET "+caminhoDaCobrancaConsultadaDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarCobrancaDoAtleta(sessoes, servicoFinanceiro)))))

	// B06/A12: o PIX global do clube (D2). A edição exige a origem do app e o
	// admin ativo, e o serviço revalida admin global ativo e versão de sessão
	// na transação; as leituras são do admin (pré-preenchimento do B06) e do
	// atleta ativo (QR Code e cópia de A12), sempre o mesmo código. Antes da
	// primeira edição, os três campos da resposta vêm null.
	mux.Handle("GET "+caminhoDoPixDoAdmin, privada(sessoes.Carregar(ExigirAdmin(sessoes, consultarPixDoClube(servicoFinanceiro)))))
	mux.Handle("PUT "+caminhoDoPixDoAdmin, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, editarPixDoClube(servicoFinanceiro))))))
	mux.Handle("GET "+caminhoDoPixDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarPixDoClube(servicoFinanceiro)))))

	// A12: o envio do comprovante PIX da própria cobrança. A mutação exige a
	// origem do app e o atleta ativo; o serviço grava o objeto sob chave do
	// servidor e só então vincula envio e transição na transação, que
	// revalida posse, elegibilidade e sessão e elege um único vencedor.
	mux.Handle("POST "+caminhoDoComprovanteDoAtleta, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAtletaAtivo(sessoes, enviarComprovante(sessoes, servicoFinanceiro))))))

	// A11/B06: a leitura temporária do comprovante guardado. São GETs privados
	// sem Origin, como as demais leituras: a atleta ativa só lê o envio dela,
	// o admin ativo só lê no escopo financeiro da categoria da cobrança, e o
	// serviço revalida conta, versão, posse/vínculo ou escopo a cada emissão,
	// confirmando o objeto no storage só depois de autorizar e antes de
	// assinar a URL de 5 minutos.
	mux.Handle("GET "+caminhoDoAcessoAoComprovanteDoAtleta, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, acessarComprovanteDoAtleta(sessoes, servicoFinanceiro)))))
	mux.Handle("GET "+caminhoDoAcessoAoComprovanteDoAdmin, privada(sessoes.Carregar(ExigirAdmin(sessoes, acessarComprovanteDoAdmin(servicoFinanceiro)))))

	// B06: a fila de comprovantes em análise por categoria e as decisões de
	// revisão (2.10, D4/D5). A leitura é um GET privado sem Origin, como as
	// demais; confirmar e recusar são mutações e exigem a origem do app, a
	// sessão e o admin ativo, com o serviço revalidando conta, versão e
	// escopo financeiro dentro da transação que trava a cobrança FOR UPDATE
	// e grava auditoria e transição juntas. A identidade do envio vai no
	// caminho, ao lado da cobrança, para uma decisão sobre um envio antigo
	// jamais revisar o reenvio em análise.
	mux.Handle("GET "+caminhoDaFilaDeRevisao, privada(sessoes.Carregar(ExigirAdmin(sessoes, listarFilaDaRevisao(servicoFinanceiro)))))
	mux.Handle("POST "+caminhoDaConfirmacaoDaRevisao, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, confirmarComprovante(servicoFinanceiro))))))
	mux.Handle("POST "+caminhoDaRecusaDaRevisao, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, recusarComprovante(servicoFinanceiro))))))

	// B07: o cancelamento auditável da cobrança. É uma mutação como as
	// decisões de revisão: exige a origem do app, a sessão e o admin
	// ativo, com o serviço revalidando a cada pedido conta, versão e
	// escopo financeiro dentro da transação que trava a cobrança
	// FOR UPDATE e grava motivo, autor e horário junto da transição.
	mux.Handle("POST "+caminhoDoCancelamentoAdmin, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, cancelarCobranca(servicoFinanceiro))))))

	// A22: a ficha do próprio atleta. A leitura é privada; a edição é uma
	// mutação e exige a origem do app antes da sessão. As duas revalidam a
	// conta e a versão da sessão na consulta ou na transação de gravação.
	mux.Handle("GET "+caminhoDoMeuPerfil, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarMeuPerfil(sessoes, consultaDePerfil)))))
	mux.Handle("PATCH "+caminhoDoMeuPerfil, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAtletaAtivo(sessoes, editarMeuPerfil(sessoes, consultaDePerfil))))))

	// A18/A19: o diretório do Clube e o destino de WhatsApp da ficha. As três
	// leituras são privadas, reservadas ao atleta ativo e recortadas pela
	// categoria da ficha da sessão; o contato só é resolvido no destino
	// explícito do botão.
	consultaDoClube := clube.NovaConsulta(sessoes.Pool())
	mux.Handle("GET "+caminhoDosMembrosDoClube, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, listarMembrosDoClube(sessoes, consultaDoClube)))))
	mux.Handle("GET "+caminhoDoMembroDoClube, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, consultarMembroDoClube(sessoes, consultaDoClube)))))
	mux.Handle("GET "+caminhoDoWhatsappDoClube, privada(sessoes.Carregar(ExigirAtletaAtivo(sessoes, redirecionarWhatsappDoClube(sessoes, consultaDoClube)))))

	// A21: a caixa de notificações do atleta ativo e do admin ativo. A leitura
	// é privada; as duas mutações de leitura exigem a origem do app antes da
	// sessão e reaplicam o destinatário e a categoria vigente na transação.
	consultaDeNotificacoes := notificacoes.NovaConsulta(sessoes.Pool())
	mux.Handle("GET "+caminhoDaCaixa, privada(sessoes.Carregar(listarNotificacoes(sessoes, consultaDeNotificacoes))))
	mux.Handle("PATCH "+caminhoDoAvisoLido, privada(protegerOrigem(sessoes, sessoes.Carregar(marcarAvisoLido(sessoes, consultaDeNotificacoes)))))
	mux.Handle("PATCH "+caminhoDaLerAte, privada(protegerOrigem(sessoes, sessoes.Carregar(marcarCaixaAteLido(sessoes, consultaDeNotificacoes)))))

	// A20: recuperação assistida. A busca e a emissão são administrativas e
	// reutilizam a autorização de B02; o consumo é anônimo e recebe o segredo
	// somente no corpo do POST, protegido pela origem do app.
	mux.Handle("POST "+caminhoDaBuscaDeConta, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, buscarContaParaRecuperacao(sessoes))))))
	mux.Handle("POST "+caminhoDaEmissaoDaRecuperacao, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAdmin(sessoes, emitirAcessoDaRecuperacao(sessoes))))))
	mux.Handle("POST "+caminhoDoConsumoDaRecuperacao, privada(protegerOrigem(sessoes, concluirRecuperacao(sessoes))))

	// Web Push por instalação: o atleta pendente (A06) e o ativo (A22) leem a
	// configuração e o status. As mutações exigem a origem do app e o
	// identificador opaco da instalação; nenhuma leitura devolve endpoint ou
	// material da inscrição.
	mux.Handle("GET "+caminhoPushConfig, privada(sessoes.Carregar(ExigirAtletaDePush(sessoes, consultarConfiguracaoPush(servicoDePush)))))
	mux.Handle("GET "+caminhoPushSubscription, privada(sessoes.Carregar(ExigirAtletaDePush(sessoes, consultarInscricaoPush(servicoDePush)))))
	mux.Handle("PUT "+caminhoPushSubscription, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAtletaDePush(sessoes, inscreverPush(servicoDePush))))))
	mux.Handle("DELETE "+caminhoPushSubscription, privada(protegerOrigem(sessoes, sessoes.Carregar(ExigirAtletaDePush(sessoes, revogarPush(servicoDePush))))))

	return ComMiddlewares(comSinalDeGravacao(comErrosJSON(mux), opcoesDoRoteador.sinalizarGravacao), log)
}

// privada mantém identidade e sessão fora de cache compartilhado, inclusive nas
// respostas de erro.
func privada(proximo http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		proximo.ServeHTTP(w, r)
	})
}

// protegerOrigem recusa as mutações cujo Origin não é o do app web, sem tocar
// na sessão.
func protegerOrigem(sessoes *autenticacao.Sessoes, proximo http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if sessoes.OrigemPermitida(r) {
			proximo.ServeHTTP(w, r)
			return
		}
		EscreverErro(w, http.StatusForbidden, "forbidden", "origem não permitida")
	})
}

// consultarSessao devolve identidade, papel e status da sessão atual. O Next usa
// a resposta para decidir a etapa do usuário.
func consultarSessao(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}
		escreverJSON(w, http.StatusOK, estado)
	})
}

// encerrarSessao revoga a sessão do pedido. Se esta sessão promoveu A05, ela
// guarda o hash do recibo criado na promoção; antes de destruir a sessão, o
// logout apaga só essa chave. A remoção da linha de sessions e a revogação das
// inscrições Web Push desta instalação acontecem na mesma transação, iniciada
// pelo DeleteCtx que o próprio Destroy do SCS executa, na ordem
// sessions -> push_subscriptions, a mesma da ativação. As outras sessões da
// mesma conta continuam válidas e um erro mantém a sessão para nova tentativa.
// Sessão sem vínculo não consulta a tabela de recibos. Sem sessão, responde 401.
func encerrarSessao(sessoes *autenticacao.Sessoes, servico *cadastro.Servico, servicoDePush *push.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente")
			return
		}
		if hashDoRecibo, vinculado := sessoes.ReciboDeCadastro(r.Context()); vinculado {
			// A retirada vem antes da transação destrutiva: se falhar, o logout
			// pode ser repetido com a mesma sessão e o vínculo ainda existe.
			if err := servico.RetirarRecibo(r.Context(), hashDoRecibo, usuarioID, versao); err != nil {
				EscreverErro(w, http.StatusInternalServerError, "internal", "encerrar a sessão")
				return
			}
		}
		// O Destroy do SCS chama o DeleteCtx do armazenamento; a marca no
		// contexto faz essa única chamada apagar a linha de sessions e revogar
		// as inscrições do vínculo no mesmo commit. Se a transação falhar,
		// nada é removido e o SCS não emite o cookie de exclusão.
		vinculo := vinculoDaSessao(r)
		ctx := autenticacao.ComRevogacaoNoLogout(r.Context(), func(ctx context.Context, tx pgx.Tx) error {
			return servicoDePush.RevogarPorVinculoNaTransacao(ctx, tx, vinculo)
		})
		if err := sessoes.Encerrar(ctx); err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "encerrar a sessão")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
