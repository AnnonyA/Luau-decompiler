local log = {}
local function range(limit)
    log[#log + 1] = "factory:" .. limit
    local index = 0
    return function()
        index += 1
        if index <= limit then return index, index * index end
        return nil
    end
end
local function bound()
    log[#log + 1] = "bound"
    return 2
end
local total = 0
for k, v in range(bound()) do total += k + v end
assert(total == 8)
assert(table.concat(log, ";") == "bound;factory:2")
print(total, table.concat(log, ";"))
