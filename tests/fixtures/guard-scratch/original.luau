local function choose(items, opts, emit)
    for _, item in items do
        if item.name then
            local name = item.name
            if opts and opts.skip and opts.skip[name .. "*"] then
                emit("star", name)
            elseif opts and opts.skip and opts.skip[name] then
                emit("exact", name)
            else
                local kind = item.kind
                if kind == 1 then
                    emit("one", name)
                elseif kind == 2 then
                    emit("two", name)
                elseif kind == 3 then
                    emit("three", name)
                else
                    continue
                end
            end
        else
            if item.kind ~= 9 then continue end
            emit("schema", "n/a")
        end
    end
    return "done", nil, #items
end
local function run(mode)
    local log = {}
    local changed = false
    local old = setmetatable({}, {__index = function(_, key)
        table.insert(log, "old:" .. tostring(key))
        return key == "a*"
    end})
    local new = setmetatable({}, {__index = function(_, key)
        table.insert(log, "new:" .. tostring(key))
        return false
    end})
    local name = setmetatable({}, {
        __tostring = function() return "a" end,
        __concat = function(_, suffix)
            table.insert(log, "key")
            changed = true
            if mode == "raise" then error("stop:key") end
            return "a" .. suffix
        end,
    })
    local opts = setmetatable({}, {__index = function(_, key)
        table.insert(log, key .. ":" .. tostring(changed))
        return if changed then new else old
    end})
    if mode == "noopts" then opts = nil end
    local function observe(tag, value)
        table.insert(log, tag .. ":" .. tostring(value))
    end
    local ok, a, b, c = pcall(choose, {{name = name, kind = 1}, {kind = 9}}, opts, observe)
    if ok then print(mode, a, b, c, table.concat(log, ","))
    else print(mode, tostring(a):match("stop:%a+"), table.concat(log, ",")) end
end
run("normal")
run("raise")
run("noopts")
