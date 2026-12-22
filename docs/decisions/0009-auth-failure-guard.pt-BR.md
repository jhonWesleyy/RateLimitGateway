# ADR 0009: Sem guarda por IP nas falhas de autenticação

> Tradução de [0009-auth-failure-guard.md](0009-auth-failure-guard.md). Em caso de divergência, a versão em inglês prevalece.

- **Status:** Aceito (reverte a proposta P3 do plano v2)
- **Data:** 2026-12-22

## Contexto
O plano v2 contava as falhas de autenticação por IP no Redis e respondia 429 depois de 20 falhas
em 15 minutos. A revisão técnica encontrou quatro problemas:
1. Atrás de um load balancer ou de um NAT corporativo, muitos clientes dividem um IP, então as
   chaves erradas de um cliente bloqueiam todos os que não têm a chave em cache.
2. Um cliente IPv6 costuma controlar um /64 inteiro (2^64 endereços). Ele contorna o contador e
   cria chaves sem limite; com `noeviction`, um Redis cheio ativa o modo fail-open do rate
   limit.
3. `INCR` seguido de `PEXPIRE` não é atômico: uma queda entre os dois bloqueia um IP para sempre.
4. O contador era lido no mesmo pipeline da busca da chave, então a guarda nunca poupou trabalho
   ao Redis.

## Decisão
Remover a guarda. **Uma requisição não autenticada nunca escreve no Redis.** Chaves malformadas e
chaves de outro ambiente são rejeitadas sem tocar no Redis. O limite por IP contra floods é papel
do load balancer ou da CDN, que vê o endereço real e barra o tráfego antes.

## Alternativas consideradas
- **Manter, corrigida** (chave válida sempre passa, IPv6 agrupado por /64, Lua atômico): deixa de
  bloquear clientes legítimos, mas só transforma um 401 em 429 para requisições que já falham, e
  custa uma escrita por falha.
- **Limitador em memória antes da busca:** protege o Redis, mas traz de volta o problema do IP
  compartilhado e conta separado em cada instância.

## Consequências
- ✅ Nenhum cliente legítimo é bloqueado pelas falhas de outro.
- ✅ Menos código, estado e configuração; o estado de limite é restrito a chaves válidas ×
  políticas.
- ✅ Adivinhar uma chave continua inviável: cada secret tem 256 bits aleatórios
  ([ADR 0008](0008-api-key-format-and-hmac-pepper.pt-BR.md)).
- ❌ Um flood de chaves aleatórias bem formadas custa um `HGETALL` cada. Risco aceito, visível em
  `rlg_auth_failures_total`.
- ❌ O `ADMIN_TOKEN` não tem limite de tentativas; ele tem no mínimo 32 caracteres e a porta dele
  não é publicada.
- ❌ O `TRUST_PROXY` agora só afeta o `X-Forwarded-For` enviado ao upstream. Um valor errado fica
  menos visível, então o gateway registra um aviso único quando um endereço privado ou loopback
  manda `X-Forwarded-For` e `TRUST_PROXY=false`.
