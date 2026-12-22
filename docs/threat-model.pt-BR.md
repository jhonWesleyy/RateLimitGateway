# RateLimitGateway — Modelo de ameaças

> Tradução de [threat-model.md](threat-model.md). Em caso de divergência, a versão em inglês prevalece.

Este documento expande a seção 3 do [plano de implementação](plan.pt-BR.md). Ele usa STRIDE
e liga cada controle ao marco que o implementa e ao teste que o verifica. É revisado ao fim
de todo marco que mexe num controle, e por completo no M8.

## 1. Escopo

**Dentro do escopo:** o processo do gateway (portas pública e interna), a instância de
Redis dele, a conexão com o upstream configurado, a imagem do container e o compose, e o
pipeline de CI que gera tudo isso.

**Fora do escopo:** a aplicação upstream em si (a API de cálculo fiscal), o load balancer /
terminador TLS na frente do gateway, o sistema operacional do host e o servidor Prometheus.
Esses são tratados como componentes externos, com controles próprios.

**Premissas:**
- O TLS é terminado por um load balancer na frente do gateway.
- A porta interna (`INTERNAL_PORT`) e o Redis só são acessíveis por uma rede privada.
- Os segredos (`API_KEY_PEPPER`, `ADMIN_TOKEN`, credencial do upstream, senha do Redis)
  chegam pelo ambiente e nunca são commitados.

## 2. Ativos

| Ativo | Por que importa |
|---|---|
| API keys dos clientes | Dão acesso ao upstream dentro dos limites de um plano |
| `API_KEY_PEPPER` | Necessário para validar qualquer chave; junto com um dump do Redis, permite verificação offline |
| `ADMIN_TOKEN` | Cria e revoga chaves |
| Credencial do upstream | Dá acesso direto ao upstream, contornando o gateway |
| Disponibilidade do upstream | A API fiscal em produção não pode ser sobrecarregada |
| Integridade dos limites | A garantia do produto: as decisões são atômicas e a concorrência nunca acrescenta requisições. O sliding window é aproximado e pode deixar passar quase 2× o limite num intervalo qualquer do tamanho da janela ([ADR 0002](decisions/0002-sliding-window-counter.pt-BR.md)) |
| Dados no Redis | Registros de chave (hashes, planos, status) e estado de rate limit |

## 3. Fronteiras de confiança e fluxo de dados

| # | Fronteira | Lado não confiável |
|---|---|---|
| TB1 | Internet → porta pública | Todo cliente, autenticado ou não |
| TB2 | Rede interna → porta interna | Operadores e Prometheus (rede confiável, mas o admin continua protegido por token) |
| TB3 | Gateway → Redis | O Redis é confiável quanto aos dados, mas o acesso é restrito por ACL |
| TB4 | Gateway → upstream | As respostas do upstream não são confiáveis (os headers são filtrados) |

```mermaid
flowchart LR
    subgraph INET[Internet - não confiável]
        C[Cliente]
    end
    subgraph LB[Load balancer - TLS]
        T[Terminação TLS]
    end
    subgraph PRIV[Rede privada]
        subgraph GW[Processo do gateway]
            PUB[Porta pública :8080<br/>checagem de upgrade, path guard,<br/>auth, rate limit, proxy]
            INT[Porta interna :9090<br/>/metrics, /admin/keys]
        end
        R[(Redis<br/>usuário ACL rlg:*)]
        OP[Operador]
        PROM[Prometheus]
    end
    subgraph UP[Upstream - externo]
        U[API upstream]
    end

    C -->|TB1: HTTPS, X-API-Key| T --> PUB
    OP -->|TB2: Bearer ADMIN_TOKEN| INT
    PROM -->|TB2: scrape| INT
    PUB -->|TB3: HGETALL, EVALSHA| R
    INT -->|TB3: CRUD de chaves| R
    PUB -->|TB4: requisição filtrada + credencial do upstream| U
    U -->|TB4: resposta, hop-by-hop removido| PUB
```

## 4. Análise STRIDE

Os marcos e os locais dos testes seguem o [plano](plan.pt-BR.md) (seções 10 e 12). "Não
automatizado" significa que o controle é verificado por revisão manual ou pela
configuração do CI, e não por um teste da suíte.

| ID | STRIDE | Ameaça | Controle | Marco | Teste que verifica |
|---|---|---|---|---|---|
| S1 | Spoofing | Adivinhar ou forçar uma API key | Secret de 256 bits; 401 idêntico para malformada, de outro ambiente, inexistente e revogada. Sem contador de tentativas ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)) | M3, M5 | `test/unit` api-key; `test/security` enumeração (respostas idênticas byte a byte) |
| S2 | Spoofing | Forjar o IP do cliente repassado ao upstream | `X-Forwarded-*`, `Forwarded` e `X-Real-IP` do cliente descartados; `TRUST_PROXY` só com CIDRs explícitos; um único aviso quando um endereço privado ou loopback manda `X-Forwarded-For` com `TRUST_PROXY=false` | M4, M5 | `test/security` headers (`X-Forwarded-For` falso nunca chega ao upstream); `test/unit` header-filter; `test/e2e` aviso |
| S3 | Spoofing | Usar o token admin a partir da internet | Admin só na porta interna (P2); token Bearer comparado em tempo constante sobre digests SHA-256 | M3, M7 | `test/integration`/`test/e2e` rotas admin (401 `unauthorized`); porta não publicada: Não automatizado — revisão manual do compose |
| T1 | Tampering | Requisições concorrentes passando do limite numa corrida | Um único script Lua atômico ([ADR 0001](decisions/0001-lua-atomicity.pt-BR.md)) | M2a, M2b | `test/integration` concorrência: exatamente 100 de 1.000; o controle ingênuo deixa passar mais |
| T2 | Tampering | Consumo parcial quando as políticas do plano e da rota valem juntas | Avaliação em duas fases, tudo ou nada ([ADR 0003](decisions/0003-two-phase-multi-policy-evaluation.pt-BR.md)) | M2b | `test/integration` duas fases: estado do plano inalterado quando a rota bloqueia |
| T3 | Tampering | Manipular o path para fugir da política de rota (R2) | Path guard estrito, que também rejeita percent-encoding de caracteres não reservados (`/v1/%63alculate`), `;` e `%3B` (X1); matching sem diferenciar maiúsculas e em fronteira de segmento (P7); os prefixos das políticas usam só caracteres não reservados | M4 | `test/security` bypass de rota; `test/property` path guard; `test/unit` policy-resolver |
| T4 | Tampering | HTTP request smuggling (CL/TE) | Parser estrito do Node (`insecureHTTPParser` desligado); hop-by-hop removido | M4 | `test/security` smuggling (CL+TE, CL duplicado) |
| T5 | Tampering | Upgrade de protocolo (h2c, WebSocket) para tunelar tráfego sem passar pelos controles | `Upgrade` ou `Connection: upgrade` → 400 `upgrade_not_supported` no `onRequest`, antes da auth (C1) | M4, M5 | `test/security` upgrade: 400 sem chave, nenhum comando no Redis, mock de upstream não recebe nada |
| T6 | Tampering | Variação de maiúsculas ou codificada de `/_gateway/` (`/_GATEWAY/x`, `/_g%61teway/x`) chegando ao upstream | Prefixo reservado casa sem diferenciar maiúsculas → 404 `not_found` (C2); variações codificadas → 400 `invalid_path` | M4, M5 | `test/security` prefixo reservado: 404 ou 400, e mock de upstream não recebe nada |
| T7 | Tampering | `now_ms` injetado usado em produção para manipular o tempo | Só os testes passam `now_ms`; em produção o argumento vai vazio e o script usa `TIME` | M2a | Teste de arquitetura: nenhum código em `src/` passa `now_ms` |
| R1 | Repudiation | Ações admin sem rastro | Log de auditoria estruturado (`admin.key.created`, `admin.key.revoked`) com id da chave e request id, nunca a chave | M3 | Não automatizado — revisão manual (a varredura de logs do M6 confere que nenhum segredo é registrado) |
| I1 | Information disclosure | Chave, token ou credencial escritos em log | `redact` do pino; serializer sem query string e sem corpo; serializer de erro com allowlist (`name`, `code`, `message`), porque o ioredis anexa os argumentos do comando aos erros e os erros de parser do undici levam bytes da resposta do upstream | M1, M6 | `test/security` vazamento: todos os logs da suíte varridos em busca de chaves, `ADMIN_TOKEN`, pepper e credencial do upstream |
| I2 | Information disclosure | Dump do Redis expõe chaves utilizáveis | Só `HMAC-SHA256(pepper, secret)` é guardado ([ADR 0008](decisions/0008-api-key-format-and-hmac-pepper.pt-BR.md)) | M3 | `test/integration` key store (CRUD); `test/unit` api-key (o HMAC muda com o pepper) |
| I3 | Information disclosure | Stack traces ou detalhes internos em erros | Formato de erro único, também para erros do Fastify e do parser HTTP; 500 genérico; falhas de conexão viram 502/504; detalhes só no log | M1, M4 | `test/security` erros: um 500 forçado não expõe stack nem mensagem interna; URL malformada, 431 e 408 no formato padrão |
| I4 | Information disclosure | Erros de configuração vazam valores de segredos | Mensagens do Zod citam a variável, nunca o valor | M1 | `test/unit` env/policies: valores inválidos falham sem repetir o valor |
| I5 | Information disclosure | Enumeração de ids pelo tempo de resposta | HMAC calculado mesmo para id inexistente, comparado com um valor fixo | M3 | `test/security` enumeração (respostas idênticas); tempo: Não automatizado — revisão de código |
| I6 | Information disclosure | Métricas revelam padrões de clientes | Porta interna; labels nunca têm id de chave, IP ou path cru | M6, M7 | Não automatizado — revisão de código das labels das métricas e do compose |
| I7 | Information disclosure | API key repassada ao upstream | `X-API-Key` removido antes do repasse | M4 | `test/e2e`/`test/security` headers: o mock de upstream nunca recebe `X-API-Key` |
| D1 | Denial of service | Corpos grandes sem autenticação (R3) | Auth e limite no `onRequest`, antes de ler o corpo; `Connection: close` na rejeição antecipada com corpo pendente; `bodyLimit` → 413 | M4, M5 | `test/e2e` corpo não lido e socket fechado em 400/401/404/429; teste de 413 |
| D2 | Denial of service | Conexões lentas (slowloris), headers gigantes | `requestTimeout`, `headersTimeout`, `keepAliveTimeout`, `maxHeaderSize` | M4 | Não automatizado — revisão manual da configuração do servidor |
| D3 | Denial of service | Flood de chaves aleatórias contra o Redis | Formato e prefixo de ambiente validados sem Redis; cache LRU; limite por IP é papel do load balancer ou da CDN ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)) | M3, M5 | `test/unit` api-key (parse rejeita variações); `test/unit` auth-service (cache) |
| D4 | Denial of service | Redis lento ou fora trava o gateway | `commandTimeout` curto, sem fila offline, modo de falha configurável | M6 | `test/integration` falhas: Redis parado no meio do teste (open/closed, cache, ready, recuperação) |
| D5 | Denial of service | Upstream lento esgota conexões | `UPSTREAM_TIMEOUT_MS` → 504; limite de conexões do undici | M4 | `test/e2e` 504 com upstream lento; limite de conexões: Não automatizado — revisão manual |
| D6 | Denial of service | Gateway sobrecarrega o upstream | Políticas por plano e por rota | M2a, M2b, M5 | `test/e2e` 429 acima do limite; duas instâncias dividem o mesmo limite; cenário de rajada do k6 (M8) |
| D7 | Denial of service | Encher a memória do Redis (`noeviction`) para forçar o fail-open, por exemplo girando os 2^64 endereços de um /64 IPv6 | Nenhum estado usa o IP como chave, e requisições não autenticadas nunca escrevem no Redis; o estado de limite é restrito a chaves válidas × políticas e tem TTL ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)) | M5 | `test/security`: nenhuma escrita no Redis sem autenticação |
| E1 | Elevation of privilege | SSRF pelo request-target (R1) | URL de destino canônica; absolute-form e `//` rejeitados; asserção de origin | M4 | `test/security` SSRF; `test/property` path guard (mesmo origin) |
| E2 | Elevation of privilege | Gateway comprometido acessa o Redis inteiro | Usuário ACL restrito a `rlg:*`, com allowlist explícita de comandos (P8); todos os testes de integração o usam | M2a, M7 | `test/integration` ACL: `FLUSHALL`, `KEYS` e chaves fora de `rlg:*` negados |
| E3 | Elevation of privilege | Dependência maliciosa ou vulnerável | Lockfile, `npm ci`, `npm audit`, Dependabot, CodeQL, actions fixadas por SHA, poucas dependências (P9) | M1 | Não automatizado — configuração do CI |
| E4 | Elevation of privilege | Escape do container | Usuário não-root, filesystem read-only, `cap_drop: ALL`, `no-new-privileges` | M7 | Não automatizado — revisão manual do Dockerfile e do compose |

## 5. Riscos aceitos

| Risco | Justificativa |
|---|---|
| Uma chave revogada continua valendo nas outras instâncias até o TTL do cache de auth (padrão 30 s) | Mantém a auth funcionando em quedas curtas do Redis ([ADR 0005](decisions/0005-failure-modes-and-auth-cache.pt-BR.md)); o TTL é configurável; a instância que revogou invalida na hora |
| O sliding window por contador é aproximado | Memória O(1) por sujeito; a estimativa nunca passa do limite, mas a contagem real pode chegar a quase 2× num intervalo qualquer do tamanho da janela: 199 em 60 s com limite 100 ([ADR 0002](decisions/0002-sliding-window-counter.pt-BR.md)) |
| Com fail-open, as requisições ficam sem limite durante uma queda do Redis | A disponibilidade da API fiscal tem prioridade; o evento é registrado em log e métrica; o modo `closed` está disponível |
| Rotacionar o pepper ou o token admin exige restart | Fora do escopo; o campo `pepperVersion` guardado permite rotação no futuro |
| O TLS fica a cargo do load balancer | O gateway aceita `rediss://` para Redis com TLS; HTTP simples dentro da rede privada |
| Um flood de chaves aleatórias bem formadas custa um `HGETALL` cada | Proteção volumétrica é papel do load balancer ou da CDN; visível em `rlg_auth_failures_total` ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)) |
| O `ADMIN_TOKEN` não tem limite de tentativas | No mínimo 32 caracteres, numa porta não publicada ([ADR 0009](decisions/0009-auth-failure-guard.pt-BR.md)) |
| Mudar os parâmetros de uma política zera a cota dela | A chave de estado inclui os parâmetros; reaproveitar o estado antigo ficaria errado por mais tempo |
| Um cliente que codifica caracteres não reservados (`%7E` no lugar de `~`) recebe 400 | Mantém uma única forma de cada path, então o path avaliado é o path enviado (X1) |
| Atrás da Cloudflare sem outro proxy, o aviso do `TRUST_PROXY` não aparece | A Cloudflare conecta a partir de endereços públicos; documentado nos cenários de deploy (plano, seção 6.5) |

**Nota sobre o HMAC com pepper:** como cada `secret` é aleatório com 256 bits, um SHA-256
simples já resistiria a força bruta offline. O HMAC com pepper é **defesa em
profundidade**: um dump só do Redis não basta para validar nenhuma chave
([ADR 0008](decisions/0008-api-key-format-and-hmac-pepper.pt-BR.md)).

## 6. Review log

| Data | Marco | Mudança |
|---|---|---|
| 2026-11-22 | M0 | Versão inicial, a partir do plano v2 aprovado, incluindo os esclarecimentos C1 (upgrade de protocolo) e C2 (prefixo reservado sem diferenciar maiúsculas) |
| 2026-12-22 | v2.1 | Guarda por IP removida (S1, S2, D3; ADR 0009); novo D7 (memória do Redis); paths codificados (T3, T6); allowlist de erros (I1); a rejeição antecipada fecha a conexão (D1); ACL verificada desde o M2a (E2); pior caso do sliding window documentado |
| 2026-12-22 | M1 | Controles I3 (erros no formato padrão, exceto o mapeamento 502/504, previsto para o M4), I4 e E3 implementados; I1 em parte (redact e serializers; a varredura de logs da suíte inteira vem no M6) |
