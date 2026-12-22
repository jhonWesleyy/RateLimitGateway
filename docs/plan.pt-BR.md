# RateLimitGateway — Plano de implementação

> Tradução de [plan.md](plan.md). Em caso de divergência, a versão em inglês prevalece.

> **Status:** v2 aprovada em 2026-11-22; emenda v2.1 aprovada em 2026-12-22.
> **Versão:** v2.1, uma emenda à v2 depois de duas revisões técnicas externas (as duas
> rodadas de mudanças estão resumidas na seção 0).
> Documentos relacionados: [modelo de ameaças](threat-model.pt-BR.md) e
> [ADRs](decisions/README.md).

---

## 0. Mudanças em relação à v1

A v1 tinha a lógica de rate limit sólida, mas a revisão encontrou **quatro falhas de
segurança reais** e dois problemas de arquitetura.

| # | Problema na v1 | Impacto | Correção na v2 |
|---|---|---|---|
| R1 | **SSRF pelo request-target.** Numa requisição em *absolute-form* (`GET http://evil.com/ HTTP/1.1`), o `req.url` do Node vem com URL completa. Com path `//evil.com/x`, `new URL(path, base)` troca o host. | Usar o gateway como proxy aberto para qualquer destino | URL de destino montada **só** a partir de `UPSTREAM_URL` + path validado; absolute-form e `//` são rejeitados (seção 6.4) |
| R2 | **Bypass da política de rota por normalização de path.** `/v1/x/../calculate`, `/v1//calculate`, `/V1/Calculate` ou `%2e%2e` não casam com o prefixo `/v1/calculate`, mas o upstream pode normalizar para ele | A política por rota é contornada | Validação estrita do path antes do matching e matching sem diferenciar maiúsculas (seção 6.4) |
| R3 | **Auth e limite rodavam depois de ler o corpo.** O `preHandler` do Fastify roda depois do parse do corpo | Cliente sem chave faz o gateway bufferizar 1 MiB por requisição (amplificação de DoS) | Auth e rate limit no hook `onRequest`, **antes** de ler o corpo (seção 2.2) |
| R4 | **Formato de chave quebrado.** `secret` em base64url contém `_` e `-`, então o parse por `_` falha | Bug funcional e ambiguidade no parse | `secret` em base62, com regex de formato fixo (seção 4.1) |
| R5 | **Rotas admin na porta pública,** protegidas só por token | Um token vazado dá controle total pela internet | Admin e `/metrics` numa **porta interna** não publicada; o token continua exigido (defesa em profundidade) |
| R6 | **Guarda de força bruta com um round-trip ao Redis a mais em toda requisição** | Latência no caminho principal | O contador só é consultado no cache miss, no mesmo pipeline do `HGETALL` |
| R7 | Redis sem senha nem ACL no compose | Qualquer processo na rede do compose lê e apaga as chaves | Usuário ACL restrito ao prefixo `rlg:*`, sem comandos perigosos, e Redis não exposto ao host |
| R8 | Nenhum controle de supply chain | Dependência comprometida passaria despercebida | CI com `npm ci`, `npm audit`, Dependabot, CodeQL e actions fixadas por SHA |

Outra mudança, que não é correção: **testes baseados em modelo.** Um modelo de
referência simples em TypeScript, comparado com o Lua em sequências aleatórias de
eventos, prova a lógica muito além de exemplos escolhidos a dedo.

### Mudanças na v2.1 (2026-12-22)

Duas revisões externas (2026-11-30 e 2026-12-21) foram conferidas contra o código-fonte das
versões das bibliotecas em uso. As mudanças aprovadas são:

| # | Problema na v2 | Mudança na v2.1 | Seções |
|---|---|---|---|
| H1 | Os parsers padrão do Fastify e o reply-from re-serializam corpos JSON, e o reply-from descarta parâmetros do `Content-Type` (como o `boundary` do multipart) | Todo corpo é um Buffer, enviado com `contentType` explícito, também quando o cliente não mandou nenhum | 6.2, 10.5 |
| H2 | No Lua do Redis, um campo de hash ausente é `false`, não `nil` | `if not tokens` / `if not w` | 5.3 |
| H3, H4 | A guarda de falhas de auth por IP bloqueia clientes legítimos atrás de um IP compartilhado, é contornada com IPv6, grava no Redis estado de quem não se autenticou, e o `INCR` + `PEXPIRE` dela não é atômico | **Guarda removida** ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)); P3 e R6 deixam de valer | 1.2, 2.2, 4.2, 5.2, 7, 8.3, 8.4 |
| H5 | A rejeição antecipada não fecha a conexão: o Node lê e descarta o corpo pendente | `Connection: close` nas respostas antecipadas com corpo pendente | 2.2, 10.5 |
| H6 | Mudar os parâmetros de uma política reaproveita o estado gravado com os antigos | O `policyId` inclui os parâmetros | 5.2 |
| M-a | A ACL não era explícita, e os comandos dentro do Lua também passam por ela | Allowlist de comandos; extras de conexão do ioredis desligados; usuário restrito nos testes desde o M2a | 7, 10.3 |
| M-b | A paginação por `createdAt` pula ou repete itens criados no mesmo milissegundo | Índice e cursor lexicográficos; criação em `MULTI` | 5.2, 8.2 |
| M-c | Erros do Fastify e do parser do Node saem fora do formato padrão | `frameworkErrors` + `clientErrorHandler`; novos códigos de erro | 8.3 |
| M-d | O keep-alive fixo de 5 s é menor que o do load balancer; o reply-from repete um GET até 10 vezes em 503 | Keep-alives configuráveis; `maxRetriesOn503: 0` | 6.1, 6.5 |
| M-e | Uma chave `rlg_test_` era aceita em ambiente `live` | O prefixo precisa ser igual a `API_KEY_ENV` | 4.1 |
| M-f | O controle ingênuo dependia do agendamento | Barreira determinística | 10.4 |
| M-g | Objetos de erro levam campos extras para os logs (argumentos de comandos do Redis, bytes da resposta do upstream) | Serializer de erro com allowlist | 9 |
| N1, N2 | O typescript-eslint não aceita o TypeScript mais novo; o Node 24 está em manutenção | TypeScript 6.0.x; Node 26, CI em 24 + 26 | 2.4, 11 |
| N3 | O texto prometia que o sliding window nunca excede a cota | Pior caso documentado (algoritmo mantido) | 5.1 |
| N4 | O reply-from recodifica a URL | Path limitado aos caracteres da RFC 3986; query repassada crua | 6.4 |
| N5 | "Sem shell no runtime" era falso com Alpine | Imagem distroless | 11 |
| F1–F5 | Refinamentos | M2 dividido em M2a/M2b; checagem dos docs no CI; `SHUTDOWN_GRACE_MS`; label `plan="none"`; Redis 8.2 | 9, 11, 12 |
| X1 | `/v1/%63alculate` ou `/v1/calculate;x=1` escapa da política da rota, embora o upstream possa resolvê-lo para `/v1/calculate` | O path guard rejeita percent-encoding de caracteres não reservados, `;` e `%3B` | 6.4 |
| X2 | Um upstream fora do ar virava 500 com a mensagem interna | Mapeamento `onError` próprio para 502/504 | 6.1 |
| X3 | O undici rejeita o header `Expect`, o que virava 500 | O `Expect` é removido | 6.3 |
| X4 | A meta de cobertura não tinha provedor de cobertura | `@vitest/coverage-v8` como dependência de dev | 2.4 |
| X5 | O pseudocódigo Lua gravava estado na fase 1 | `commit` é uma função, chamada só na fase 2 | 5.3 |
| X6 | Um arquivo de ACL versionado não pode conter a senha | Só as regras são versionadas; a senha vem do ambiente | 11 |

Também na v2.1: CORS fica fora do escopo (seção 13), os cenários de deploy estão
documentados (seção 6.5) e há um marco opcional M9 (seção 12.1).

---

## 1. Decisões

### 1.1 Decisões do autor
- **A1.** API keys no Redis com `noeviction` + AOF.
- **A2.** Cache local de chaves validadas (TTL curto); fail-open/closed vale para o rate limit.
- **A3.** Planos e políticas por rota em arquivo de configuração versionado, validado por Zod.
- **A4.** Política do plano e da rota valem juntas (a requisição precisa passar nas duas).

### 1.2 Propostas (aprovadas em 2026-11-22)

| # | Proposta | Muda a especificação? | Status |
|---|---|---|---|
| P1 | Health em `/_gateway/health/{live,ready}` na porta pública | Sim (path) | Aprovada |
| P2 | **Porta interna** (`INTERNAL_PORT`) para `/metrics` e `/admin/keys`, não publicada no compose | Sim (onde as rotas ficam) | Aprovada |
| P3 | Guarda de força bruta: falhas de auth por IP; consultada só no cache miss | Acrescenta funcionalidade | **Removida na v2.1** ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)) |
| P4 | Chave do cliente no header `X-API-Key` | Detalha | Aprovada |
| P5 | Formato `rlg_{live\|test}_<id base62 12>_<secret base62 43>` | Detalha | Aprovada |
| P6 | Políticas em JSON (sem dependência de YAML) | Detalha | Aprovada |
| P7 | Validação estrita de path e URL de destino canônica (R1, R2) | Detalha "validar toda entrada" | Aprovada |
| P8 | Redis com usuário ACL e senha, sem porta exposta ao host | Acrescenta | Aprovada |
| P9 | Supply chain no CI: Dependabot, CodeQL, `npm audit`, actions fixadas por SHA | Acrescenta (sem dependência em runtime) | Aprovada |
| P10 | `fast-check` como dependência **de desenvolvimento**, para testes de propriedade e de modelo | Acrescenta uma dependência de dev | Aprovada |
| P11 | `docs/threat-model.md` (STRIDE) + `SECURITY.md` (como reportar vulnerabilidades) | Acrescenta documentação | Aprovada |

### 1.3 Esclarecimentos aprovados (2026-11-22)

Duas ambiguidades da v2, resolvidas na aprovação:

| # | Esclarecimento | Onde aparece |
|---|---|---|
| C1 | Requisição com header `Upgrade` (inclui h2c e WebSocket) ou com `Connection: upgrade` → **400 `upgrade_not_supported`**, rejeitada no `onRequest` **antes da autenticação**, sem tocar no Redis nem no upstream | 2.2, 6.3, 8.3, 10.6, 13 |
| C2 | O prefixo reservado `/_gateway/` casa **sem diferenciar maiúsculas**. Qualquer variação (`/_GATEWAY/x`, `/_Gateway/x`) que não seja rota de health → **404 `not_found`**, e nunca é repassada ao upstream. Uma variação codificada (`/_g%61teway/x`) é rejeitada antes pelo path guard, com 400 (v2.1) | 2.2, 6.4, 8.1, 10.6 |

---

## 2. Arquitetura

### 2.1 Visão de componentes

```mermaid
flowchart LR
    C[Cliente] -->|HTTPS via LB/TLS| P

    subgraph GW[Gateway - processo Node]
        direction TB
        P[Porta pública :8080<br/>proxy + /_gateway/health]
        I[Porta interna :9090<br/>/metrics + /admin/keys]
        subgraph CORE[Domínio]
            AUTH[AuthService]
            RL[RateLimiter]
            POL[PolicyResolver]
            PX[ProxyService]
        end
        CACHE[(Cache LRU<br/>de chaves)]
        P --> AUTH --> RL --> PX
        AUTH --- CACHE
        RL --- POL
        I --> AUTH
    end

    AUTH -->|HGETALL| R[(Redis 8.2<br/>ACL + AOF + noeviction)]
    RL -->|EVALSHA rate-limit.lua| R
    PX -->|undici via reply-from| U[Upstream<br/>UPSTREAM_URL]
    PROM[Prometheus] -.->|scrape rede interna| I
    ADM[Operador] -.->|rede interna + token| I
```

**Estilo:** camadas com portas e adaptadores, numa versão enxuta. O domínio (`auth`,
`ratelimit`, `proxy`) depende de **interfaces** (`KeyStore`, `RateLimitStore`, `Clock`),
não do ioredis. Os adaptadores Redis implementam essas interfaces.

Isso tem três ganhos:
1. Testes unitários do domínio usam fakes em memória: são rápidos e sem Docker.
2. As regras ficam legíveis, sem detalhes de Redis no meio.
3. Trocar o armazenamento das chaves (A1) no futuro mexe num único arquivo.

Não há framework de injeção de dependência: `buildApp(deps)` recebe as dependências
prontas, o que deixa a composição explícita e testável.

### 2.2 Pipeline de uma requisição (ordem dos hooks do Fastify)

A ordem importa para a segurança: **tudo que pode rejeitar barato roda antes de ler o
corpo.**

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente
    participant G as Gateway
    participant K as Cache local
    participant R as Redis
    participant U as Upstream

    Note over G: onRequest (corpo ainda NÃO foi lido)
    C->>G: POST /v1/calculate + X-API-Key
    G->>G: requestId; Upgrade / Connection: upgrade → 400 (C1)
    G->>G: validação do path (400); prefixo reservado sem diferenciar maiúsculas → 404 (C2)
    G->>G: formato e prefixo de ambiente da chave (401 se inválida, sem tocar no Redis)
    G->>K: busca id
    alt cache miss
        G->>R: HGETALL rlg:key:{id}
        G->>K: guarda registro (TTL)
    end
    G->>G: HMAC + timingSafeEqual (401 se falhar)
    G->>G: PolicyResolver(plano, método, path)
    G->>R: EVALSHA rate-limit.lua (todas as políticas, tudo ou nada)
    alt bloqueado
        G-->>C: 429 + RateLimit-* + Retry-After
    end
    Note over G: preParsing/parse: lê o corpo com limite (413)
    Note over G: handler: proxy
    G->>U: método + path validado + query + corpo, headers filtrados
    U-->>G: resposta (streaming)
    Note over G: onSend: RateLimit-*, X-Request-Id, remove hop-by-hop
    G-->>C: resposta
```

Uma requisição rejeitada (400, 401, 404 ou 429) **nunca** tem o corpo interpretado nem
bufferizado. Por padrão, o Node ainda leria e descartaria o corpo pendente para reaproveitar a
conexão; por isso, toda resposta antecipada a uma requisição com corpo pendente
(`Content-Length` > 0 ou `Transfer-Encoding`) envia `Connection: close`, que fecha o socket
depois da resposta.

**Invariante:** uma requisição não autenticada nunca escreve no Redis.

### 2.3 Estrutura de pastas

```
.
├── src/
│   ├── index.ts                    # composição: carrega config, cria adaptadores, sobe as 2 portas, shutdown
│   ├── app/
│   │   ├── public-app.ts           # Fastify público: hooks + health + proxy catch-all
│   │   └── internal-app.ts         # Fastify interno: /metrics + /admin/keys
│   ├── config/
│   │   ├── config-error.ts         # erro de inicialização que cita o campo, nunca o valor
│   │   ├── env.ts                  # schema Zod do env (falha rápido, sem mostrar segredos)
│   │   └── policies.ts             # schema Zod do JSON de políticas + validação cruzada
│   ├── domain/                     # regras puras, sem I/O
│   │   ├── api-key.ts              # formato, geração base62 sem viés, HMAC, comparação
│   │   ├── policy-resolver.ts      # (plano, método, path) → políticas
│   │   ├── rate-limit-headers.ts   # escolhe a política mais restritiva → headers
│   │   ├── path-guard.ts           # validação estrita de path (R2) + chave de matching
│   │   └── ports.ts                # interfaces KeyStore, RateLimitStore, Clock
│   ├── services/
│   │   ├── auth-service.ts         # cache + store + verificação
│   │   └── key-cache.ts            # LRU com TTL (~40 linhas)
│   ├── adapters/redis/
│   │   ├── client.ts               # ioredis: timeouts curtos, sem fila offline
│   │   ├── key-store.ts            # implementa KeyStore
│   │   ├── rate-limit-store.ts     # implementa RateLimitStore via defineCommand
│   │   └── scripts/rate-limit.lua  # os dois algoritmos + avaliação em duas fases
│   ├── http/
│   │   ├── hooks/                  # request-id, path-guard, auth, rate-limit (todos onRequest)
│   │   ├── proxy/
│   │   │   ├── target-url.ts       # monta a URL de destino canônica (R1)
│   │   │   ├── header-filter.ts    # entrada e saída: hop-by-hop, X-Forwarded, chave, credencial
│   │   │   └── proxy-route.ts      # catch-all com @fastify/reply-from
│   │   ├── admin-routes.ts
│   │   ├── health-routes.ts
│   │   └── errors.ts               # formato único e error handler sem stack trace
│   └── observability/
│       ├── logger.ts               # pino: redact + serializers seguros
│       └── metrics.ts              # registry + definições das métricas
├── config/policies.example.json
├── test/
│   ├── unit/                       # domínio e serviços com fakes
│   ├── property/                   # fast-check: path-guard, api-key, modelo vs Lua
│   ├── integration/                # Redis real (Testcontainers)
│   ├── e2e/                        # gateway completo + Redis + upstream mock
│   ├── security/                   # SSRF, smuggling, path bypass, vazamento em logs
│   └── helpers/                    # container Redis, upstream mock, captura de logs, modelo de referência
├── tools/mock-upstream/            # upstream mock (compose e k6)
├── load/k6/                        # cenários + script de execução
├── scripts/
│   ├── check-docs.mjs              # CI: as duas versões dos docs estão em sincronia
│   └── smoke.sh                    # verificação de ponta a ponta do compose
├── deploy/
│   ├── redis.conf                  # AOF, noeviction
│   └── redis-users.acl             # usuário do gateway restrito (só regras, sem senha)
├── docs/
│   ├── plan.md / plan.pt-BR.md
│   ├── threat-model.md / threat-model.pt-BR.md
│   └── decisions/                  # ADRs (inglês + pt-BR)
├── .github/
│   ├── workflows/ci.yml            # lint, typecheck, testes, audit
│   ├── workflows/codeql.yml
│   └── dependabot.yml
├── Dockerfile                      # multi-stage, não-root, distroless (sem shell no runtime)
├── docker-compose.yml              # gateway + redis (+ mock-upstream e k6 por profile)
├── .env.example  .gitignore  .dockerignore  .nvmrc
├── LICENSE  SECURITY.md  README.md  README.pt-BR.md
└── package.json  package-lock.json  tsconfig.json  eslint.config.js  .prettierrc  vitest.config.ts
```

**Regra de dependência entre camadas** (verificada com `no-restricted-imports` do
ESLint):
- `domain/` não importa nada de `adapters/`, `http/` nem bibliotecas de I/O;
- `services/` importa só de `domain/`;
- `http/` e `adapters/` podem importar de `domain/` e `services/`.

### 2.4 Stack e dependências

| Pacote | Tipo | Justificativa |
|---|---|---|
| `fastify` | runtime | servidor HTTP; hooks com ordem clara; traz o pino |
| `@fastify/reply-from` | runtime | proxy sobre undici, mantido pela equipe do Fastify (ADR) |
| `ioredis` | runtime | `defineCommand` (EVALSHA com fallback automático para `NOSCRIPT`), pipelines |
| `zod` | runtime | validação de env, config e entrada |
| `prom-client` | runtime | métricas Prometheus |
| `typescript`, `@types/node`, `tsx` | dev | build e execução em desenvolvimento |
| `vitest`, `@vitest/coverage-v8`, `testcontainers` | dev | testes, meta de cobertura e Redis real |
| `fast-check` | dev (P10) | testes de propriedade e de modelo |
| `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, `prettier` | dev | qualidade |

Ficam de fora, de propósito: dotenv (o Node tem `--env-file`), bibliotecas de LRU, de
UUID (`crypto.randomUUID`) e de YAML (P6), e `@fastify/http-proxy` (camada desnecessária
sobre o reply-from). O `pino` não é dependência direta: o `logger.ts` só monta as opções
(redact, serializers, stream) que o Fastify usa para criar o logger.

**Versões:** as estáveis que instalam juntas sem `--force` nem `--legacy-peer-deps`. O
TypeScript fica em `~6.0.3`, porque o typescript-eslint exige `<6.1.0`; o Dependabot ignora
versões mais novas do TypeScript até isso mudar.

**Runtime:** Node 26 LTS (`.nvmrc`, imagem Docker). O CI roda em matriz 24 + 26.
TypeScript com `strict`, `noUncheckedIndexedAccess` e `exactOptionalPropertyTypes`.
Módulos ESM (`"type": "module"`, `module: NodeNext`).

---

## 3. Modelo de ameaças (resumo; versão completa em [threat-model.pt-BR.md](threat-model.pt-BR.md))

**Ativos:** API keys, `API_KEY_PEPPER`, `ADMIN_TOKEN`, credencial do upstream,
disponibilidade do upstream (a API fiscal), integridade dos limites.

**Fronteiras de confiança:**
1. Internet → porta pública
2. Rede interna → porta interna
3. Gateway → Redis
4. Gateway → upstream

| STRIDE | Ameaça | Controle |
|---|---|---|
| **S**poofing | Adivinhar ou forçar uma chave | 256 bits de entropia; 401 idêntico para inexistente, revogada, malformada e de outro ambiente |
| S | Forjar o IP do cliente repassado ao upstream | `X-Forwarded-*` do cliente descartado; `TRUST_PROXY` só com CIDRs explícitos |
| S | Usar o token admin a partir da internet | Admin só na porta interna (P2) + token com comparação em tempo constante |
| **T**ampering | Corrida para passar do limite | Lua atômico, provado por teste de concorrência + teste de controle |
| T | Path manipulado para fugir da política de rota | Path guard estrito, incluindo percent-encoding de caracteres não reservados e `;` (P7, R2, X1) |
| T | Request smuggling (CL/TE) | Parser estrito do Node (`insecureHTTPParser` desligado); hop-by-hop removido; teste dedicado |
| T | Upgrade de protocolo (h2c, WebSocket) para tunelar tráfego sem passar pelos controles | `Upgrade` ou `Connection: upgrade` → 400 antes da auth (C1) |
| T | Variação de maiúsculas em `/_gateway/` para chegar ao upstream | Prefixo reservado casa sem diferenciar maiúsculas → 404 (C2) |
| **R**epudiation | Ações admin sem rastro | Log de auditoria estruturado em criar e revogar (id da chave, ação, request id; nunca a chave) |
| **I**nformation disclosure | Chave ou token em log | `redact` do pino + serializer sem query string e sem corpo + serializer de erro com allowlist + teste que varre todos os logs da suíte |
| I | Dump do Redis expõe chaves | Só o HMAC é guardado, e sem o pepper o dump é inútil |
| I | Stack trace e detalhes internos em erros | Error handler único; 500 genérico; detalhes só no log |
| I | Enumeração de ids por tempo de resposta | Para id inexistente, o HMAC é calculado mesmo assim e comparado com um valor fixo |
| I | Métricas revelam padrões de clientes | Porta interna; labels sem id de chave |
| **D**oS | Corpos grandes e conexões lentas (slowloris) | Auth antes do corpo (R3); `Connection: close` na rejeição antecipada; `bodyLimit`; `requestTimeout`, `headersTimeout`, `keepAliveTimeout`; `maxHeaderSize` |
| D | Flood de chaves aleatórias contra o Redis | Formato validado sem Redis; cache LRU; limite por IP é papel do load balancer ou da CDN (ADR 0009) |
| D | Encher a memória do Redis para forçar o fail-open | Só requisições autenticadas criam estado, limitado a chaves × políticas |
| D | Redis lento derruba o gateway | `commandTimeout` curto, sem fila offline, modo de falha configurável |
| D | Upstream lento esgota conexões | `UPSTREAM_TIMEOUT_MS` + limite de conexões do undici |
| **E**levation of privilege | SSRF pelo request-target (R1) | URL de destino canônica; absolute-form e `//` rejeitados |
| E | Gateway comprometido acessa o Redis inteiro | ACL restrita a `rlg:*` e sem comandos perigosos (P8) |
| E | Dependência maliciosa | Lockfile, `npm ci`, audit, Dependabot, CodeQL, poucas dependências (P9) |
| E | Escape do container | Usuário não-root, filesystem read-only, `cap_drop: ALL`, `no-new-privileges` |

**Riscos aceitos e documentados:**
- Uma chave revogada continua valendo até o TTL do cache (padrão 30 s) em outras instâncias.
- O sliding window por contador é aproximado: quase 2× o limite pode passar num intervalo
  qualquer do tamanho da janela (seção 5.1).
- Um flood de chaves aleatórias bem formadas custa um `HGETALL` cada (ADR 0009).
- Mudar os parâmetros de uma política zera a cota dela (seção 5.2).
- Com fail-open, há uma janela sem limite durante uma queda do Redis.
- Rotação de pepper e de token admin exige restart.
- TLS fica a cargo do load balancer na frente; o gateway aceita `rediss://` para Redis com TLS.

Uma observação honesta, registrada no
[ADR 0008](decisions/0008-api-key-format-and-hmac-pepper.pt-BR.md): como o `secret` é aleatório com 256 bits,
um SHA-256 simples já seria seguro contra força bruta offline. O HMAC com pepper é
**defesa em profundidade**: um dump só do Redis não basta para validar nada.

---

## 4. Segurança das credenciais

### 4.1 API keys
- **Formato:** `rlg_{live|test}_<id>_<secret>`, validado pela regex
  `^rlg_(live|test)_([0-9A-Za-z]{12})_([0-9A-Za-z]{43})$`. O prefixo permite cadastrar um
  padrão no *secret scanning* do GitHub.
- **Geração:**
  - `secret` tem 43 caracteres base62 (~256 bits) e `id` tem 12 (~71 bits, não é segredo);
  - ambos vêm de `crypto.randomBytes` com **rejection sampling**, para não haver viés de
    módulo (descarta bytes ≥ 248 = 4 × 62).
- **Armazenamento:** `HMAC-SHA256(API_KEY_PEPPER, secret)` em hex, mais
  `pepperVersion: "v1"`.
- **Verificação:**
  1. parse da regex, e o prefixo precisa ser igual a `API_KEY_ENV` (uma chave `test` em
     ambiente `live` recebe o mesmo 401 genérico, sem tocar no Redis);
  2. busca pelo `id`;
  3. HMAC do `secret`;
  4. `crypto.timingSafeEqual` entre buffers de mesmo tamanho.
  Id inexistente ou chave revogada passam pelo mesmo cálculo e produzem a mesma resposta.
- **Exibição:** a chave completa aparece só na resposta `201` da criação. Listagens
  mostram `keyPreview` (`rlg_live_<id>_…`).

### 4.2 Token admin
- Exigido mesmo na porta interna, com `Authorization: Bearer`.
- Comparação: `timingSafeEqual(sha256(recebido), sha256(ADMIN_TOKEN))`. Os digests têm
  tamanho fixo, então o tamanho do token não vaza.
- Não há limite de tentativas: a porta não é publicada e o token tem no mínimo 32 caracteres
  ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)).

### 4.3 Segredos de configuração
- O Zod exige no mínimo 32 caracteres em `API_KEY_PEPPER` e `ADMIN_TOKEN`, e rejeita
  valores iguais aos placeholders do `.env.example`.
- Mensagens de erro de configuração citam o nome da variável, **nunca o valor**.

---

## 5. Rate limiting

### 5.1 Algoritmos

**Token bucket.** Capacidade `C`, recarga `r` tokens/s. Permite rajadas de até `C` e
mantém a média `r`.

**Sliding window por contador (ADR).** Mantém a contagem da janela atual (`c`) e da
anterior (`p`). A estimativa é `p × (1 − f) + c`, onde `f` é a fração já percorrida da
janela atual.

Comparação com o log em ZSET:
- o log é exato, mas usa memória proporcional ao limite (O(limite) por sujeito);
- o contador usa O(1), mas supõe tráfego uniforme na janela anterior.

**Garantia testada:** a *estimativa* nunca passa do limite, e numa janela nova passam
exatamente `limit` requisições.

**Pior caso:** a contagem *real* num intervalo qualquer do tamanho da janela pode chegar a
quase 2× o limite. Com limite de 100 por 60 s, uma rajada no fim de uma janela seguida de
tráfego constante na próxima deixa passar 199 requisições em 60 s. Diferente da janela fixa,
que libera as outras 100 de imediato, o excesso fica diluído na janela seguinte
([ADR 0002](decisions/0002-sliding-window-counter.pt-BR.md)).

### 5.2 Modelo de dados no Redis

| Chave | Tipo | Conteúdo | TTL |
|---|---|---|---|
| `rlg:key:<id>` | HASH | `hash`, `pepperVersion`, `plan`, `name`, `status`, `createdAt`, `revokedAt` | nenhum |
| `rlg:keys:index` | ZSET | membro `<createdAt, 13 dígitos>:<id>`, score sempre 0 (paginação com `ZRANGE ... BYLEX`) | nenhum |
| `rlg:rl:tb:{key:<id>}:<policyId>` | HASH | `tokens` (float), `ts` (ms) | `ceil(C/r)` + 1 s |
| `rlg:rl:sw:{key:<id>}:<policyId>` | HASH | `w` (índice da janela), `c`, `p` | 2 × janela |

- O `policyId` inclui os parâmetros: `plan:pro:sw:1000:60000`, `plan:free:tb:20:1`,
  `route:calculate:sw:30:60000`. Assim, mudar um parâmetro começa de um estado limpo (a cota
  daquela política zera uma vez) e o estado antigo expira pelo TTL.
- O HASH da chave e a entrada dela no índice são gravados num único `MULTI`.
- A hash tag `{key:<id>}` coloca todas as políticas de um sujeito no mesmo slot, então as
  chaves de limite continuam compatíveis com Redis Cluster sem custo.
- Chave de limite ausente equivale a "cheio/zerado", então a expiração por TTL nunca
  muda o resultado.
- Quando a memória enche (`noeviction`), as escritas falham, e o modo de falha decide o
  que acontece.

### 5.3 Script Lua (pseudocódigo)

Um único `rate-limit.lua`, registrado com `defineCommand` (EVALSHA com reenvio
automático em `NOSCRIPT`).

```lua
-- KEYS[i] = estado da política i
-- ARGV[1] = now_ms ("" em produção → usa TIME; só os testes enviam valor)
-- ARGV[2] = n; depois, para cada política: alg ("tb"|"sw"), p1, p2
--   tb: p1 = capacity, p2 = refill por segundo
--   sw: p1 = limit,    p2 = janela em ms

local function now_ms()
  if ARGV[1] ~= "" then return tonumber(ARGV[1]) end
  local t = redis.call("TIME")                    -- {segundos, microssegundos}
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end

local function token_bucket(key, cap, refill_s, now)
  local rate = refill_s / 1000                    -- tokens por ms
  local tokens, ts = HMGET(key, "tokens", "ts")
  if not tokens then tokens, ts = cap, now        -- campo ausente é false, não nil
  else tokens, ts = tonumber(tokens), tonumber(ts) end
  tokens = min(cap, tokens + max(0, now - ts) * rate)   -- recarga proporcional
  local allowed = tokens >= 1
  local after = allowed and (tokens - 1) or tokens
  return { allowed, cap, floor(after),
           ceil((cap - after) / rate),                  -- reset: até encher
           allowed and 0 or ceil((1 - tokens) / rate),  -- retry: até ter 1 token
           commit = function()                          -- só roda na fase 2
             HSET(key, tokens=after, ts=now); PEXPIRE(key, ceil(cap/rate) + 1000)
           end }
end

local function sliding_window(key, limit, win, now)
  local idx = floor(now / win)
  local w, c, p = HMGET(key, "w", "c", "p")
  if w then w, c, p = tonumber(w), tonumber(c), tonumber(p) end
  if not w              then w, c, p = idx, 0, 0
  elseif idx == w + 1   then w, c, p = idx, 0, c    -- virou uma janela
  elseif idx >  w + 1   then w, c, p = idx, 0, 0    -- ficou mais de uma janela parado
  end
  local f = (now - idx * win) / win
  local est = p * (1 - f) + c
  local allowed = est + 1 <= limit
  local left = (idx + 1) * win - now
  local retry = 0
  if not allowed then
    if c + 1 <= limit then                           -- então p > 0: espera o peso de p cair
      retry = ceil(((1 - (limit - c - 1) / p) - f) * win)
    else                                             -- só na próxima janela, quando c vira p
      retry = left + ceil(max(0, 1 - (limit - 1) / c) * win)
    end
  end
  local c_after = allowed and (c + 1) or c
  return { allowed, limit, max(0, floor(limit - est - (allowed and 1 or 0))),
           (c_after > 0) and (left + win) or left,
           retry,
           commit = function() HSET(key, w=w, c=c_after, p=p); PEXPIRE(key, 2 * win) end }
end

-- Fase 1: avalia tudo, sem gravar
local now, all_ok, out = now_ms(), true, {}
for i = 1, n do
  local r = (alg[i] == "tb") and token_bucket(KEYS[i], ...) or sliding_window(KEYS[i], ...)
  all_ok = all_ok and r.allowed
  out[i] = r
end
-- Fase 2: grava só se TODAS permitiram (sem consumo parcial)
if all_ok then for each r: r.commit() end
-- floor/ceil explícitos: o Redis trunca números Lua para inteiro na resposta
return flatten({allowed and 1 or 0, limit, remaining, reset_ms, retry_ms} for each r)
```

Requisitos de ambiente: Redis 7 ou mais novo (o script usa `TIME` e conta com a replicação
por efeitos, que é o padrão). O projeto roda e é testado no Redis 8.2.

**`now_ms` injetável:** o `RateLimitStore` recebe um `Clock` opcional. Em produção o
clock não é passado e o argumento vai vazio. O teste de arquitetura garante que nenhum
código em `src/` passa `now_ms`, só os testes.

### 5.4 Políticas

```json
{
  "plans": {
    "free": { "algorithm": "token_bucket",   "capacity": 20,  "refillPerSecond": 1 },
    "pro":  { "algorithm": "sliding_window", "limit": 1000,   "windowSeconds": 60 }
  },
  "routes": [
    { "id": "calculate", "method": "POST", "pathPrefix": "/v1/calculate",
      "plans": ["free"], "algorithm": "sliding_window", "limit": 30, "windowSeconds": 60 }
  ]
}
```

Validação na inicialização. O processo não sobe se alguma regra falhar:
- ids únicos; nomes de plano e ids de rota usam só `[a-z0-9-]`, e `none` é reservado (é a
  label de métrica das requisições não autenticadas);
- planos citados em `routes` precisam existir;
- `pathPrefix` precisa passar pelo path guard e usar só caracteres não reservados (letras,
  dígitos, `-`, `.`, `_`, `~`) e `/`. Como o guard rejeita esses caracteres quando vêm em
  percent-encoding, nenhuma forma codificada de um prefixo protegido escapa do matching;
- números inteiros positivos, com teto razoável;
- `capacity ≥ 1`.

Matching: o prefixo mais longo vence. A comparação ignora maiúsculas e só casa em
fronteira de segmento (`/v1/calculate` casa com `/v1/calculate/x`, mas não com
`/v1/calculatex`).

### 5.5 Headers
- `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (segundos relativos,
  arredondados para cima) em toda resposta que passou pelo limite. No 429 também vai
  `Retry-After` (inteiro ≥ 1).
- Com várias políticas: se a requisição foi bloqueada, os headers mostram a política com
  maior `retry`; se foi permitida, a de menor `remaining`.
- O ADR registra que esse trio vem das primeiras versões do draft da IETF e que versões
  posteriores passaram a usar `RateLimit`/`RateLimit-Policy`.

---

## 6. Proxy

### 6.1 Biblioteca
`@fastify/reply-from` (ADR): undici por baixo, streaming da resposta, mantido pela equipe
do Fastify. A filtragem de headers e a URL de destino são **código nosso**, não o padrão
da biblioteca.

- **Sem retentativas:** `retriesCount: 0` e `maxRetriesOn503: 0` (o padrão da biblioteca
  reenvia um GET até 10 vezes quando o upstream responde 503).
- **`onError` próprio:** timeouts → 504 `upstream_timeout`; qualquer outra falha de conexão →
  502 `upstream_unavailable`. O padrão da biblioteca responderia 500 com a mensagem interna.

### 6.2 Corpo
- `removeAllContentTypeParsers()` mais um único parser `'*'` com `parseAs: 'buffer'` e
  `BODY_LIMIT_BYTES` (padrão 1 MiB) → 413. O upstream recebe os bytes exatos.
- O `reply.from()` recebe `body: request.body` e sempre um `contentType`: o header completo do
  cliente, ou `application/octet-stream` quando não há nenhum. Sem isso, a biblioteca
  serializaria o Buffer como JSON. Quando o cliente não mandou `Content-Type`, o header é
  removido de novo no `rewriteRequestHeaders`.
- Corpo em `GET` ou `HEAD` não é repassado (o Fastify não o lê).
- O corpo só é lido depois que auth e limite passaram (R3).
- Streaming de corpos grandes fica fora do escopo.

### 6.3 Headers

**Na requisição ao upstream:**
- **Remove:**
  - `X-API-Key`;
  - os hop-by-hop (`Connection`, `Keep-Alive`, `Proxy-Authenticate`,
    `Proxy-Authorization`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`) e qualquer
    header listado dentro de `Connection`;
  - `Forwarded`, `X-Forwarded-*` e `X-Real-IP` vindos do cliente;
  - `Host`, que é recalculado a partir do upstream;
  - `Expect`, que o undici não suporta.
- **Adiciona:** `X-Forwarded-For` (o IP resolvido, sem a cadeia do cliente),
  `X-Forwarded-Proto`, `X-Request-Id`, e a credencial do upstream quando configurada (ela
  sobrescreve o mesmo header que viesse do cliente).

**Credencial do upstream:** opcional e desligada por padrão, mas completa: injeção,
sobrescrita do header do cliente, redact nos logs (pelo nome configurado) e a varredura de
logs. O Zod exige que `UPSTREAM_AUTH_HEADER` seja um token HTTP válido e rejeita `Host`,
`Content-Length`, `X-API-Key` e nomes hop-by-hop.

**Upgrade de protocolo (C1):** antes de qualquer remoção, uma requisição que traga o header
`Upgrade` (h2c, WebSocket ou outro) ou que tenha `upgrade` entre os tokens de `Connection`
é rejeitada com 400 `upgrade_not_supported` no `onRequest`, antes da autenticação. Por isso
a remoção do `Upgrade` acima é só uma segunda camada.

**Na resposta ao cliente:**
- remove os hop-by-hop;
- remove `Server` e `X-Powered-By` vindos do upstream;
- adiciona `X-Request-Id` e os headers `RateLimit-*`.

### 6.4 Path guard e URL de destino (R1, R2)

O path guard roda em `onRequest`, sempre sobre `request.raw.url`. Se o path é rejeitado, a
resposta é 400 `invalid_path`, sem tocar no Redis.

**É rejeitado:**
- request-target que não começa com `/`, ou seja, absolute-form (`http://...`) e
  authority-form;
- path que começa com `//`;
- segmentos vazios (`/a//b`), `.` ou `..`;
- `\` ou caracteres de controle;
- percent-encoding de `/`, `\`, `.` ou NUL (`%2F`, `%5C`, `%2E`, `%00`), em qualquer caixa;
- percent-encoding de qualquer caractere não reservado (letras, dígitos, `-`, `.`, `_`, `~`),
  em qualquer caixa: `/v1/%63alculate` não casaria com a política de `/v1/calculate`, mas o
  upstream pode decodificá-lo para essa rota (X1);
- `;` e `%3B`, porque alguns servidores removem `;...` dos segmentos do path;
- qualquer caractere que a RFC 3986 não permite num path;
- percent-encoding malformado ou que não seja UTF-8 válido;
- path com mais de 2.048 bytes.

**Prefixo reservado (C2):** depois da validação, se o path começa com `/_gateway/` sem
diferenciar maiúsculas (`/_GATEWAY/x`, `/_Gateway/x`), ele é tratado pelo gateway. Só as
rotas de health exatas respondem; qualquer outra variação → 404 `not_found`. Esses paths
**nunca** são repassados ao upstream.

**Chave de matching:** o path validado em minúsculas, usado **só** para escolher a
política. O path enviado ao upstream é o **mesmo** path validado, sem nenhuma
re-normalização. Assim, o path que foi avaliado é exatamente o que o upstream recebe.

**Query:** repassada byte a byte, pela opção `queryString` do reply-from; sem isso, a
biblioteca recodificaria caracteres como `'` e `{`. Ela não é restrita à RFC 3986, porque
clientes legítimos mandam, por exemplo, `a[]=1`.

**Trade-off:** pela RFC 3986, `%7E` e `~` são equivalentes, mas um cliente que codifica um
caractere não reservado recebe 400. Rejeitar é preferível a decodificar para o matching,
porque mantém uma única forma de cada path.

**URL de destino:**
- `origin` + `basePath` saem de `new URL(UPSTREAM_URL)`, calculados uma vez na
  inicialização;
- a URL final é `origin + basePath + pathValidado + search`: o reply-from recebe `origin` como
  base e `basePath + pathValidado` como source;
- **nunca** se usa `new URL(req.url, base)`;
- uma asserção final confere que `target.origin === upstream.origin`.

### 6.5 Timeouts e limites do servidor

| Configuração | Padrão | Protege contra |
|---|---|---|
| `requestTimeout` | 30 s | requisições que nunca terminam |
| `headersTimeout` (Node, pela opção `http` do Fastify) | 10 s | slowloris nos headers |
| `SERVER_KEEPALIVE_MS` (`keepAliveTimeout`) | 72 s | conexões ociosas; precisa ser maior que o tempo ocioso do proxy |
| `UPSTREAM_KEEPALIVE_MS` (undici) | 4 s | reusar um socket que o upstream já fechou |
| `maxHeaderSize` | 16 KiB (padrão do Node) | headers gigantes |
| `bodyLimit` | 1 MiB | corpos grandes |
| `UPSTREAM_TIMEOUT_MS` | 10 s | upstream lento → 504 |
| conexões do undici por origin | 128 | esgotar sockets |

**Cenários de deploy.** A hospedagem ainda não foi definida, então os dois ajustes são
configuráveis. Se o proxy mantém uma conexão ociosa por mais tempo que o gateway, ele pode
reusar um socket fechado e responder um 502 intermitente.

| Cenário | `TRUST_PROXY` | `SERVER_KEEPALIVE_MS` |
|---|---|---|
| VPS com Nginx | IP do proxy ou CIDR da rede Docker | 72000 (o [Nginx](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#keepalive_timeout) mantém conexões ociosas por 60 s) |
| VPS com Caddy | IP do proxy ou CIDR da rede Docker | 125000 ([Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy): 2 min) |
| PaaS com load balancer | CIDR informado pela plataforma | maior que o tempo ocioso do load balancer; 72000 basta para 60 s (padrão do [AWS ALB](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html)) |
| Cloudflare direto na origem | faixas publicadas pela Cloudflare | 905000 ([Cloudflare](https://developers.cloudflare.com/fundamentals/reference/connection-limits/): 900 s) |

Com Cloudflare **e** Nginx/Caddy, o keep-alive segue o proxy local e `TRUST_PROXY` lista os
dois.

**Aviso de configuração errada:** com `TRUST_PROXY=false`, a primeira requisição que traz
`X-Forwarded-For` e vem de endereço privado ou loopback gera um único `warn` por processo:
provavelmente há um proxy na frente, e o upstream está recebendo o IP do proxy como se fosse
o do cliente. O aviso **não** aparece com a Cloudflare direto na origem, porque os endereços
dela são públicos.

---

## 7. Falha do Redis e autenticação

- **ioredis:** `commandTimeout` de 50 ms, `enableOfflineQueue: false`,
  `maxRetriesPerRequest: 1`, reconexão com backoff. Também `enableReadyCheck: false`,
  `disableClientInfo: true` e `maintNotifications: 'disabled'`, para que `INFO` e `CLIENT` não
  sejam necessários (enquanto o Redis carrega os dados, os comandos e o `PING` do readiness
  falham de qualquer forma).
- **Usuário ACL** (o usuário `default` fica desligado): `~rlg:* -@all +ping +hgetall +hset
  +hmget +pexpire +time +eval +evalsha +zadd +zrange +multi +exec`. Os comandos chamados dentro
  do Lua também passam pela ACL, e o ioredis envia `EVAL` na primeira chamada de cada conexão.
- **Só o banco 0:** o ioredis só envia `SELECT` para um banco diferente de 0. O Zod aceita
  `REDIS_URL` sem índice ou com `/0`, e rejeita qualquer outro índice e qualquer query string
  (`?db=2` também seleciona um banco).
- **Autenticação:**
  - chave no cache LRU (TTL `AUTH_CACHE_TTL_MS`, padrão 30 s; capacidade
    `AUTH_CACHE_MAX`, padrão 10.000) → segue;
  - chave fora do cache com Redis fora → **503**, independente do modo;
  - só chaves válidas entram no cache (não há cache negativo);
  - a revogação invalida o cache na hora na instância que revogou.
- **Rate limit:** `REDIS_FAILURE_MODE=open` deixa passar **sem** headers `RateLimit-*`,
  incrementa `rlg_ratelimit_fail_open_total` e registra log `warn`, com no máximo um log
  por segundo para não inundar os logs. `closed` responde 503.

---

## 8. Contrato da API

### 8.1 Porta pública (`PORT`, padrão 8080)

| Método | Rota | Auth | Resposta |
|---|---|---|---|
| `*` | qualquer path fora de `/_gateway/` | `X-API-Key` | resposta do upstream |
| `GET` | `/_gateway/health/live` | nenhuma | `200 {"status":"ok"}` |
| `GET` | `/_gateway/health/ready` | nenhuma | `200` se o Redis responde a `PING`, senão `503`; o corpo não traz detalhes |
| `*` | outro path sob `/_gateway/`, sem diferenciar maiúsculas (C2) | n/a | `404 not_found` (nunca é repassado ao upstream) |

### 8.2 Porta interna (`INTERNAL_PORT`, padrão 9090; não publicada)

| Método | Rota | Auth | Resposta |
|---|---|---|---|
| `GET` | `/metrics` | nenhuma | formato Prometheus |
| `POST` | `/admin/keys` | Bearer | `201 {id, key, name, plan, createdAt}` |
| `GET` | `/admin/keys?limit=1..100&cursor=` | Bearer | `200 {items[], nextCursor}` |
| `DELETE` | `/admin/keys/:id` | Bearer | `204`; `404` se não existir; revogar de novo dá `204` |

Corpo do `POST`: `{"name": "1–64 [A-Za-z0-9 _.-]", "plan": "<plano existente>"}`, em
modo Zod `strict` (campos extras → 400).

O `cursor` é o último membro lido do índice (`<createdAt>:<id>`), validado por regex. Chaves
criadas no mesmo milissegundo não são puladas nem repetidas.

### 8.3 Formato de erro

```json
{ "error": { "code": "rate_limited", "message": "Rate limit exceeded.",
             "requestId": "…", "retryAfterSeconds": 3 } }
```

| HTTP | `code` |
|---|---|
| 400 | `validation_error`, `invalid_path` (também para URL malformada), `upgrade_not_supported` (C1), `bad_request` (rejeitada pelo parser HTTP) |
| 401 | `missing_api_key`, `invalid_api_key` (resposta idêntica para malformada, de outro ambiente, inexistente e revogada), `unauthorized` (admin) |
| 404 | `not_found` |
| 408 | `request_timeout` |
| 413 | `payload_too_large` |
| 414 | `uri_too_long` (só parâmetro de rota, como `/admin/keys/:id`) |
| 415 | `unsupported_media_type` |
| 429 | `rate_limited` |
| 431 | `headers_too_large` |
| 500 | `internal_error` |
| 502 | `upstream_unavailable` |
| 503 | `service_unavailable` |
| 504 | `upstream_timeout` |

Erros gerados pelo Fastify (`frameworkErrors`) e pelo parser HTTP do Node
(`clientErrorHandler`: 400, 408, 431) usam o mesmo formato, sem repetir a URL. Os erros do
parser acontecem antes de existir uma requisição, então recebem um `requestId` próprio.

### 8.4 Variáveis de ambiente

| Variável | Padrão | Observação |
|---|---|---|
| `PORT` / `INTERNAL_PORT` | 8080 / 9090 | |
| `UPSTREAM_URL` | obrigatória | http(s); pode ter path base |
| `UPSTREAM_TIMEOUT_MS` | 10000 | |
| `UPSTREAM_AUTH_HEADER` + `UPSTREAM_AUTH_VALUE` | opcionais | sempre juntas; regras do nome do header na seção 6.3 |
| `REDIS_URL` | obrigatória | aceita `rediss://` e usuário:senha; só o banco 0, sem query string (seção 7) |
| `REDIS_FAILURE_MODE` | `open` | `open` \| `closed` |
| `API_KEY_PEPPER`, `ADMIN_TOKEN` | obrigatórias | ≥ 32 caracteres, diferentes dos placeholders |
| `API_KEY_ENV` | `live` | `live` \| `test`; só chaves com esse prefixo são aceitas |
| `TRUST_PROXY` | `false` | `false` ou lista de CIDRs; cenários na seção 6.5 |
| `SERVER_KEEPALIVE_MS` / `UPSTREAM_KEEPALIVE_MS` | 72000 / 4000 | seção 6.5 |
| `SHUTDOWN_GRACE_MS` | 20000 | no mínimo `UPSTREAM_TIMEOUT_MS` + 5000 (seção 9) |
| `BODY_LIMIT_BYTES` | 1048576 | |
| `AUTH_CACHE_TTL_MS` / `AUTH_CACHE_MAX` | 30000 / 10000 | |
| `POLICIES_FILE` | `config/policies.json` | |
| `LOG_LEVEL` | `info` | |

---

## 9. Observabilidade

**Logs (pino, JSON).**
- Uma linha por requisição com: `requestId`, método, **path sem query**, status, plano,
  `keyId`, `durationMs`, `upstreamMs` e resultado do limite.
- `redact` em `x-api-key`, `authorization`, `cookie`, `set-cookie` e no header da
  credencial do upstream.
- Corpos nunca são registrados.
- Erros são registrados por uma allowlist (`name`, `code`, `message`). O serializer padrão do
  pino copia todas as propriedades, e o ioredis anexa os argumentos do comando aos erros.
- Ações admin geram log de auditoria com `event: "admin.key.created" | "admin.key.revoked"`.

**Métricas** (prefixo `rlg_`):

| Métrica | Tipo | Labels |
|---|---|---|
| `rlg_requests_total` | counter | `plan`, `outcome` (`allowed`, `rate_limited`, `unauthorized`, `invalid`, `error`) |
| `rlg_gateway_overhead_seconds` | histogram | `plan` |
| `rlg_upstream_duration_seconds` | histogram | `status_class` |
| `rlg_upstream_errors_total` | counter | `kind` (`timeout`, `connection`) |
| `rlg_redis_failures_total` | counter | `operation` (`auth`, `ratelimit`, `health`) |
| `rlg_ratelimit_fail_open_total` | counter | nenhuma |
| `rlg_auth_failures_total` | counter | `reason` (`missing`, `invalid`) |
| métricas padrão de processo | | |

**Cardinalidade:** as labels nunca usam id de chave, IP ou path cru. `plan` vem de um
conjunto fechado, o da configuração, mais `none` para requisições sem chave válida.

**Health:**
- `live` não toca em dependências;
- `ready` faz `PING` com timeout de 200 ms;
- durante o shutdown (drenagem), `ready` responde 503 enquanto o servidor ainda aceita
  requisições por 5 s; depois o servidor fecha e espera as que estão em andamento. Em
  `SHUTDOWN_GRACE_MS`, a saída do processo é forçada.

---

## 10. Estratégia de testes

**Meta de cobertura:** 90% de linhas em `domain/` e `services/`, verificada no CI. Fora
disso, o critério é ter testes que exercitem os comportamentos, não um número.

### 10.1 Unitários (`test/unit`, sem I/O, fakes das portas)
- `api-key`: formato; alfabeto base62; unicidade em 10 mil chaves; HMAC muda com o
  pepper; a comparação rejeita hash diferente e tamanho diferente; parse rejeita variações.
- `policy-resolver`: prefixo mais longo; fronteira de segmento; método; plano; sem
  maiúsculas.
- `rate-limit-headers`: escolha da política, arredondamentos, `Retry-After ≥ 1`.
- `key-cache`: TTL, LRU, invalidação.
- `auth-service`: cache hit e miss; chave de outro ambiente; Redis fora com e sem cache.
- `header-filter` e `target-url`: cada regra da seção 6.
- `env` e `policies`: válidos passam; cada inválido falha com mensagem **sem o valor**.

### 10.2 Propriedade (`test/property`, fast-check, P10)
- **Path guard:** para qualquer string aceita, a URL de destino tem o mesmo origin do
  upstream, nenhum segmento `.` ou `..` depois de decodificada e um `pathname` idêntico a
  `basePath` + o path recebido.
- **Path guard:** nenhum path aceito contém percent-encoding de caractere não reservado.
- **API key:** gerar e depois fazer parse devolve os mesmos `id` e `secret`; nenhuma
  string fora da regex passa no parse.
- **Modelo vs Lua (o teste principal):** sequências aleatórias de
  `(avanço de tempo, requisição)` rodadas no **modelo de referência em TS** e no
  **script Lua em Redis real** devem produzir as mesmas decisões e os mesmos headers.
  O modelo de referência é escrito para ser óbvio, não rápido.

### 10.3 Integração (`test/integration`, Testcontainers)
O tempo é controlado por `now_ms`, sem `sleep`. Todos os testes conectam com o usuário ACL
restrito.
- **Token bucket:** rajada até `C`; bloqueio; recarga proporcional; teto em `C`;
  `retry`/`reset` corretos.
- **Sliding window:** exatamente `limit` numa janela nova; decaimento na virada; reset
  depois de duas janelas; seguir o `retry` informado resulta em requisição permitida.
- **Duas fases:** com plano permitindo e rota bloqueando, o estado do plano fica
  **inalterado**.
- **TTL:** as chaves expiram e voltam ao estado cheio.
- **Mudança de política:** parâmetros novos não reaproveitam o estado anterior.
- **Key store:** CRUD, paginação (incluindo chaves com o mesmo `createdAt`), revogação
  idempotente.
- **ACL:** com o usuário restrito, `FLUSHALL`, `KEYS` e chaves fora de `rlg:*` são
  negados.

### 10.4 Concorrência
- 1.000 chamadas simultâneas em 20 conexões Redis independentes, com limite 100 →
  **exatamente 100**, nos dois algoritmos. Todas as chamadas são emitidas antes de aguardar
  qualquer uma.
- **Controle:** a implementação ingênua (GET → decide → SET em TS), no mesmo harness, com uma
  barreira: todas as leituras terminam antes de qualquer escrita começar. Ela permite **mais**
  que 100, e o teste afirma isso. A barreira torna o resultado determinístico.
- **E2E:** duas instâncias do gateway compartilhando o Redis respeitam juntas o mesmo
  limite.

### 10.5 E2E (`test/e2e`)
O fluxo completo, com upstream mock (servidor HTTP em porta aleatória que devolve o que
recebeu):
- chave válida → 200 com headers `RateLimit-*`; sem chave → 401; chave revogada → 401
  depois do TTL do cache; estouro → 429.
- O corpo **não** é lido quando a auth falha (o mock de upstream não recebe nada e o
  socket é fechado).
- Método, path e query chegam intactos; 413, 502 (incluindo upstream fora do ar) e 504.
- **Fidelidade do corpo:** o SHA-256 do corpo enviado e do recebido é o mesmo para JSON com
  `12345678901234567890.123456789`, form, multipart, binário e um corpo **sem
  `Content-Type`**.
- **Sem retentativas:** com o upstream respondendo 503, um GET chega a ele exatamente uma vez.
- **Keep-alive:** depois de 30 s ociosa, uma nova requisição no mesmo socket recebe resposta
  normal (o `headersTimeout` de 10 s não pode fechar uma conexão ociosa).
- **Rejeição antecipada:** com corpo pendente, o socket é fechado depois da resposta. O teste
  só aceita um reset de conexão depois de ler a resposta completa.
- `Expect: 100-continue` não causa erro.
- **Aviso do `TRUST_PROXY`:** registrado uma única vez, e só para um endereço privado ou
  loopback que manda `X-Forwarded-For`.

### 10.6 Segurança (`test/security`)
- **SSRF:** absolute-form, `//evil.com`, `/%2F%2Fevil.com`, `@`, mistura de barras →
  400, e o mock de upstream **nunca** recebe a requisição.
- **Bypass de rota:** `/v1/x/../calculate`, `/v1//calculate`, `/V1/CALCULATE`,
  `/v1/%2e%2e/calculate` → 400 ou caem na política certa. `/v1/%63alculate` e
  `/v1/calculate;x=1` → 400.
- **Smuggling:** `Content-Length` + `Transfer-Encoding` juntos, e `Content-Length`
  duplicado → rejeitados.
- **Upgrade (C1):** `Upgrade: websocket`, `Upgrade: h2c` (com `HTTP2-Settings`) e
  `Connection: keep-alive, Upgrade` → 400 `upgrade_not_supported`, mesmo sem `X-API-Key`.
  Nenhum comando chega ao Redis e o mock de upstream não recebe nada.
- **Prefixo reservado (C2):** `/_GATEWAY/x`, `/_Gateway/admin/keys` e
  `/_gateway/HEALTH/unknown` → 404 `not_found`; `/_g%61teway/x` → 400 `invalid_path`. O mock de
  upstream não recebe nada.
- **Headers:** um `X-Forwarded-For` falso não chega ao upstream; `X-API-Key` nunca chega ao
  upstream; a credencial do upstream configurada sobrescreve o mesmo header vindo do cliente.
- **Autenticação:** `OPTIONS` sem chave → 401, como qualquer requisição; chave `test` em
  ambiente `live` → 401. Nenhuma requisição não autenticada escreve no Redis.
- **Vazamento:** um transport do pino captura **todos** os logs da suíte, e o teste
  afirma que nenhuma chave gerada, o `ADMIN_TOKEN`, o pepper nem a credencial do upstream
  aparecem.
- **Erros:** um 500 forçado não expõe stack trace nem mensagem interna. URL malformada, 431 e
  408 usam o formato padrão.
- **Enumeração:** as respostas para id inexistente e para secret errado são idênticas,
  byte a byte.

### 10.7 Falhas
- Redis parado no meio do teste (`container.stop()`):
  - modo `open` → passa sem headers; modo `closed` → 503;
  - chave em cache continua autenticando; chave fora do cache → 503;
  - `ready` → 503; as métricas incrementam.
- Redis volta → o gateway se recupera sem restart.

### 10.8 Carga (k6, via `docker compose --profile load`)
- **Linha de base:** k6 direto no mock de upstream.
- **Overhead:** a mesma carga passando pelo gateway, dentro do limite. A diferença de
  p50, p95 e p99 é a latência que o gateway adiciona.
- **Rajada:** acima do limite; a contagem de 429 tem que bater com o esperado pela
  política.
- O README registra só números de execuções reais, com a máquina, os recursos dos
  containers e as versões usadas.

---

## 11. Docker, CI e supply chain

**Dockerfile** (multi-stage):
- `deps` (`npm ci`) → `build` (`tsc`) → `runtime`, com
  `gcr.io/distroless/nodejs26-debian13:nonroot` fixado por digest, só `dist/` e as
  dependências de produção (`npm ci --omit=dev`);
- usuário não-root, fornecido pela imagem;
- `HEALTHCHECK` em forma exec, chamando `/_gateway/health/live` com o próprio Node (a imagem
  não tem shell nem curl).

**Compose:**
- Gateway com `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]`,
  `security_opt: [no-new-privileges:true]` e limites de memória e CPU.
- `stop_grace_period: 25s` no gateway, maior que `SHUTDOWN_GRACE_MS`.
- Redis 8.2 fixado por digest, com `deploy/redis.conf` + ACL, **sem `ports:`** (só a rede
  interna), e volume para o AOF. O repositório guarda só as regras da ACL; a senha vem do
  ambiente quando o container sobe.
- Porta interna do gateway **não publicada**; para acessar localmente, usar
  `docker compose exec`, rodando o Node (não há shell).
- Profiles `dev` (mock-upstream) e `load` (mock-upstream + k6).

**CI** (`.github/workflows/ci.yml`):
- `permissions: contents: read`;
- actions fixadas por SHA;
- matriz Node 24 e 26;
- passos: `npm ci` → checagem dos docs (`scripts/check-docs.mjs`: status dos marcos e número
  de títulos iguais em `plan.md` e `plan.pt-BR.md`, e traduções existentes) → lint → typecheck →
  unit + property → integration + e2e + security
  (Docker do runner) → cobertura → `npm audit --omit=dev --audit-level=high`.

**Também:** `codeql.yml` (análise de JS/TS, gratuita para repositório público) e
`dependabot.yml` (npm e github-actions, semanal).

**Do seu lado, nas configurações do GitHub:** ativar *secret scanning* + *push
protection* e proteger o branch `main` (CI obrigatório antes do merge).

---

## 12. Marcos

Critério comum a todos os marcos:
- lint, typecheck e testes verdes, localmente e no CI;
- `docs/plan.md` e `plan.pt-BR.md` atualizados;
- commit em Conventional Commits, com o e-mail noreply;
- resumo para você (o que foi feito, como verificar e o próximo passo).

| # | Marco | Entregas | Critério de pronto específico | Status |
|---|---|---|---|---|
| **M0** | Documentação base | `plan.md`/`plan.pt-BR.md`, `threat-model` (2 idiomas), ADRs 0001–0008 (2 idiomas), `.gitignore`, `LICENSE`, `SECURITY.md` | Arquivos no `main`; rascunho removido | ✅ Concluído |
| **M1** | Fundação | `package.json` + lockfile, tsconfig estrito, ESLint (com regra de camadas) e Prettier, Vitest, `env.ts`, `policies.ts`, `logger.ts`, `errors.ts`, `public-app` com `/_gateway/health/live`, `check-docs.mjs`, CI + CodeQL + Dependabot | CI verde no GitHub; o teste de config prova que segredos não aparecem em erros; erros do Fastify e do parser no formato padrão | ✅ Concluído |
| **M2a** | Rate limiting: base e token bucket | `ports.ts`, `rate-limit.lua` (token bucket), `rate-limit-store.ts`, helpers do Testcontainers, regras da ACL | Integração do token bucket com o usuário restrito; teste de ACL verde; concorrência exata em 100/1.000; controle ingênuo com barreira falhando | ✅ Concluído |
| **M2b** | Rate limiting: sliding window e políticas juntas | Sliding window e duas fases no `rate-limit.lua`, modelo de referência | Integração do sliding window e das duas fases; propriedade modelo vs Lua (≥ 1.000 sequências) nos dois algoritmos; concorrência exata em 100/1.000 | Pendente |
| **M3** | API keys e admin | `api-key.ts`, `key-store.ts`, `key-cache.ts`, `internal-app` com `/admin/keys`, log de auditoria | Unitários + propriedade de chave; CRUD e paginação integrados; chave de outro ambiente rejeitada; a chave aparece só no 201; teste de enumeração idêntica | Pendente |
| **M4** | Proxy | `path-guard.ts`, `target-url.ts`, `header-filter.ts`, `proxy-route.ts`, timeouts, keep-alives, limite de corpo, credencial do upstream | Fidelidade do corpo, sem retentativas e keep-alive ocioso por 30 s; todos os testes de proxy e `test/security` de SSRF, bypass, smuggling, Upgrade (C1) e prefixo reservado (C2) verdes | Pendente |
| **M5** | Pipeline completo | Hooks `onRequest` (upgrade → path → auth → limite), headers no `onSend`, `auth-service` | E2E completo; corpo não lido e socket fechado em 400/401/404/429; nenhuma escrita no Redis sem autenticação; Upgrade rejeitado antes da auth (C1); duas instâncias respeitando o mesmo limite | Pendente |
| **M6** | Resiliência e observabilidade | Modos open/closed, `ready` com drenagem, todas as métricas, teste de vazamento em logs | Testes de Redis parado e recuperação; `/metrics` com todas as séries; varredura de logs limpa | Pendente |
| **M7** | Container | Dockerfile distroless, compose endurecido, `redis.conf` + ACL, mock-upstream, `.env.example`, `scripts/smoke.sh` | `docker compose up` sobe tudo; o smoke script (criar chave → chamar → 429 → revogar → 401) passa | Pendente |
| **M8** | Carga e documentação | Cenários k6, execução real, `README.md` + `README.pt-BR.md` completos | Números reais no README (ou instruções, se não der para rodar); docs batem com o código; revisão final do threat model | Pendente |
| **M9** | Demo pública (opcional) | Deploy real, seção da demo no README, ADR com a plataforma escolhida | Seção 12.1 | Pendente |

**ADRs** (cada um em inglês + pt-BR, índice em [decisions/README.md](decisions/README.md)):
1. [Lua para atomicidade](decisions/0001-lua-atomicity.pt-BR.md)
2. [Sliding window por contador](decisions/0002-sliding-window-counter.pt-BR.md)
3. [Avaliação em duas fases de várias políticas](decisions/0003-two-phase-multi-policy-evaluation.pt-BR.md)
4. [Chaves no Redis com noeviction + AOF](decisions/0004-api-keys-in-redis-noeviction-aof.pt-BR.md)
5. [Modos de falha e cache de autenticação](decisions/0005-failure-modes-and-auth-cache.pt-BR.md)
6. [`@fastify/reply-from` como proxy](decisions/0006-fastify-reply-from-proxy.pt-BR.md)
7. [Formato dos headers de rate limit](decisions/0007-rate-limit-headers-format.pt-BR.md)
8. [Formato da chave e HMAC com pepper](decisions/0008-api-key-format-and-hmac-pepper.pt-BR.md)
9. [Sem guarda por IP nas falhas de autenticação](decisions/0009-auth-failure-guard.pt-BR.md)

### 12.1 Escopo do M9 (opcional)

A plataforma é escolhida no próprio M9, com um ADR dela.

- **Upstream:** só um mock, nunca a API fiscal; uma chave pública na frente dela seria uma
  porta de abuso. O mock da demo devolve um **JSON fixo** com
  `Content-Type: application/json` e nunca faz eco do corpo nem dos headers da requisição.
- **Chave da demo:** `API_KEY_ENV=test`, um plano `demo` com limite baixo e a chave publicada
  no README. Todos dividem a cota, então um script pode esgotá-la, e aí os outros visitantes
  recebem 429. Isso fica documentado ao lado da chave, e a CDN ou o proxy da demo limita as
  requisições por IP (coerente com o [ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)).
- **Segredos:** no cofre da plataforma ou, numa VPS, num arquivo com modo `600` fora do
  repositório.
- **TLS:** fornecido pela plataforma, pelo Caddy ou pela Cloudflare; HTTP redireciona para
  HTTPS.
- **Critério de pronto:** o smoke test passa pela URL pública; `/metrics`, `/admin` e o Redis
  são inacessíveis de fora; o IP real do cliente chega ao mock, conferido no log dele (o
  `TRUST_PROXY` está certo); o keep-alive é maior que o do proxy; o limite por IP está ativo;
  o README traz a URL, o custo e como desligar a demo.

---

## 13. Fora do escopo

- Interface gráfica, OAuth, multi-região, billing (como na especificação).
- Rotação de pepper e de token sem restart.
- Redis Cluster (as chaves de limite já são compatíveis; criar uma API key grava em dois slots
  e não é).
- CORS: a API fiscal é chamada só servidor a servidor. Um `OPTIONS` sem chave recebe 401, como
  qualquer requisição.
- Limite por IP no gateway (é papel do load balancer ou da CDN; ver ADR 0009).
- *Stale-if-error* no cache de chaves (conflita com a revogação).
- Streaming de corpos grandes.
- TLS no próprio gateway (fica a cargo do load balancer).
- WebSockets, h2c e qualquer `Upgrade` (requisições com `Upgrade` ou `Connection: upgrade`
  são rejeitadas com 400 `upgrade_not_supported`; ver C1).
