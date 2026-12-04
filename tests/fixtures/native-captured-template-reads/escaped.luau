local first = { Desired = 1, Next = 2 }
local second = { Desired = 3, Next = 4 }
local function supports(payload, request)
    if type(payload) == "table" then
        local kind = payload.kind
        if kind == first.Desired or kind == first.Next then
            return true
        end
    end
    if request == second.Desired or request == second.Next then
        return true
    end
    return false
end

local function choose(state)
    if state == nil then return nil end
    if not supports(state.payload, state.request and state.request.kind) then return nil end
    return state.answer, first
end

local x, identity = choose({payload={kind=2},answer="left"})
local y, secondIdentity = choose({request={kind=4},answer="right"})
print(x, identity == first)
print(y, secondIdentity == first)
print(choose({payload={kind=0},answer="invalid"}))
