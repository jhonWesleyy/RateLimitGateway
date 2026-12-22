-- Token bucket check. Redis runs a script to completion, so read, decide and write are one
-- atomic step (ADR 0001).
--
-- KEYS[1] = state of the policy: HASH { tokens, ts }
-- ARGV[1] = now in ms; "" in production, which uses the clock of Redis. Only tests send it.
-- ARGV[2] = capacity (tokens)
-- ARGV[3] = refill (tokens per second)
--
-- Returns { allowed (1|0), limit, remaining, reset_ms, retry_ms }.

local function now_ms()
  if ARGV[1] ~= "" then return tonumber(ARGV[1]) end
  local time = redis.call("TIME") -- { seconds, microseconds }
  return tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
end

-- Evaluates without writing. `commit` stores the new state and is only called when allowed.
--
-- The math uses thousandths of a token: a refill of r tokens per second is exactly r
-- thousandths per ms, so every value is an integer. Adding fractions of a token would drift,
-- and a client that waited exactly retry_ms could still be blocked.
local function token_bucket(key, capacity, refill, now)
  local full = capacity * 1000
  local level = full -- a missing key is a full bucket
  local state = redis.call("HMGET", key, "tokens", "ts")
  if state[1] then -- a missing field is false, not nil
    local stored = math.floor(tonumber(state[1]) * 1000 + 0.5)
    local elapsed = math.max(0, now - tonumber(state[2]))
    level = math.min(full, stored + elapsed * refill)
  end

  local allowed = level >= 1000
  local after = allowed and level - 1000 or level
  return {
    allowed = allowed,
    limit = capacity,
    remaining = math.floor(after / 1000),
    reset_ms = math.ceil((full - after) / refill),
    retry_ms = allowed and 0 or math.ceil((1000 - level) / refill),
    commit = function()
      redis.call("HSET", key, "tokens", after / 1000, "ts", now)
      -- Once the time to refill has passed, the key says nothing that its absence does not.
      redis.call("PEXPIRE", key, math.ceil(full / refill) + 1000)
    end,
  }
end

local result = token_bucket(KEYS[1], tonumber(ARGV[2]), tonumber(ARGV[3]), now_ms())
if result.allowed then result.commit() end
return { result.allowed and 1 or 0, result.limit, result.remaining, result.reset_ms, result.retry_ms }
