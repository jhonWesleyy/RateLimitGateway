# ADR 0006: `@fastify/reply-from` como camada de proxy

> Tradução de [0006-fastify-reply-from-proxy.md](0006-fastify-reply-from-proxy.md). Em caso de divergência, a versão em inglês prevalece.

- **Status:** Aceito
- **Data:** 2026-11-22
- **Emendado:** 2026-12-22 (plano v2.1): padrões da biblioteca que precisam ser substituídos.

## Contexto
O gateway precisa repassar método, path, query e corpo ao upstream configurado, com
timeouts, limite de corpo, streaming da resposta e tratamento correto dos headers. A
autenticação e o rate limit precisam rodar em hooks `onRequest`, antes de o corpo ser lido.
A especificação pede para avaliar `@fastify/http-proxy` ou undici.

## Decisão
Usar `@fastify/reply-from` dentro de uma rota catch-all nossa. Ele é mantido pela equipe do
Fastify, usa undici por baixo e já trata o streaming da resposta e o mapeamento de erros do
upstream. As partes que importam para a segurança são **código nosso e testado**, não o
padrão da biblioteca: a URL de destino canônica (`origin + basePath + pathValidado + search`,
nunca `new URL(req.url, base)`) e a filtragem de headers na entrada e na saída.

A leitura do código da versão 12.9.2 mostrou padrões que não servem para este gateway, então
eles são sempre substituídos:
- **Corpo:** um único parser em Buffer no Fastify, e o `reply.from()` sempre recebe `body` e
  `contentType`. Sem isso, o JSON é re-serializado (números perdem precisão), o `boundary` do
  multipart se perde ou o próprio Buffer é serializado como JSON.
- **Query:** repassada crua pelo `queryString`, porque a biblioteca a recodifica.
- **Retentativas:** `retriesCount: 0` e `maxRetriesOn503: 0` (o padrão reenvia um GET até 10
  vezes em 503).
- **Erros:** um `onError` nosso transforma timeouts em 504 e as demais falhas de conexão em 502.
  O padrão responde 500 com a mensagem interna.
- **Keep-alive:** configurável com o upstream (`UPSTREAM_KEEPALIVE_MS`) e com o cliente
  (`SERVER_KEEPALIVE_MS`).

## Alternativas consideradas
- **`@fastify/http-proxy`:** uma camada sobre o reply-from com prefixo fixo; não precisamos
  dela, porque nossa rota e nossos hooks já definem o fluxo.
- **undici direto:** mais controle, mas teríamos de reimplementar streaming, mapeamento de
  erros e casos de borda que o reply-from já cobre.
- **`http-proxy` / `node-http-proxy`:** não é nativo do Fastify e tem manutenção menos ativa.

## Consequências
- ✅ Dependência pequena, bem mantida e alinhada com o framework do servidor.
- ✅ As regras de segurança são explícitas e têm testes unitários, sem depender do
  comportamento da biblioteca.
- ❌ Dependemos das opções e hooks do reply-from para reescrever headers; uma versão major
  pode exigir ajustes (o Dependabot e os testes detectam).
- ❌ Streaming do corpo da requisição fica fora do escopo; os corpos são bufferizados até
  `BODY_LIMIT_BYTES`.
