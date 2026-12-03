local function configure(maker, metatable, clock)
    local function build(scope, seed, constructor)
        local current = clock()
        local record = setmetatable({
            first = current,
            seen = {},
            soon = {},
            scope = scope,
            state = "idle",
            cache = {},
            last = maker(scope, seed, constructor),
        }, metatable)
        local cleanup = function()
            record.scope = nil
        end
        table.insert(scope, cleanup)
        return record
    end
    local function escape(scope, seed)
        local current = clock()
        local record = {first = current, seen = {}, state = "idle", scope = scope, soon = {}}
        record.last = maker(scope, seed, record)
        return setmetatable(record, metatable)
    end
    return build, escape
end
return configure
