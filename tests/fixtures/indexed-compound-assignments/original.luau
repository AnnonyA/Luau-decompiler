local function exercise(mode)
    local log = {}
    local count = 0
    local sentinel = {}
    local mt = {}
    mt.__index = function(self, key)
        log[#log+1] = "lookup:" .. rawget(self, "name") .. ":" .. key
        return setmetatable({}, { __add = function(_, value)
            log[#log+1] = "add:" .. tostring(value)
            return value + 5
        end })
    end
    mt.__newindex = function(self, key, value)
        log[#log+1] = "store:" .. rawget(self, "name") .. ":" .. key
        rawset(self, key, value)
    end
    local first = setmetatable({ name = "first" }, mt)
    local second = setmetatable({ name = "second" }, mt)
    local function receiver()
        count += 1
        log[#log+1] = "receiver:" .. count
        return if count == 1 then first else second
    end
    local function key()
        log[#log+1] = "key"
        return "slot"
    end
    local function rhs()
        log[#log+1] = "rhs"
        if mode == "throw" then error(sentinel, 0) end
        return 7, 99
    end
    local ok, err = pcall(function()
        if mode == "two" then
            receiver()[key()] = receiver()[key()] + rhs()
        elseif mode == "local" then
            local recv, index = receiver(), key()
            recv[index] = recv[index] + rhs()
        else
            receiver()[key()] += rhs()
        end
    end)
    print(mode, ok, err == sentinel, rawget(first, "slot"), rawget(second, "slot"), table.concat(log, ","))
end
exercise("local")
exercise("one")
exercise("two")
exercise("throw")
