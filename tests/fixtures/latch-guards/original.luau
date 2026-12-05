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
    local events = {}
    local counter = 0
    local value = setmetatable({}, {__index = function(_, key)
        table.insert(events, "lookup:" .. key)
        return key == "a*" or key == "b"
    end})
    local opts = setmetatable({}, {__index = function(_, key)
        counter += 1
        table.insert(events, key .. ":" .. tostring(counter))
        if mode == "error" and counter == 2 then error("stop:second") end
        return if mode == "alternating" and counter % 2 == 1 then nil else value
    end})
    if mode == "none" then opts = nil end
    local function emit(tag, name)
        table.insert(events, tag .. ":" .. name)
    end
    local items = {{name = "a", kind = 2}, {name = "b", kind = 1}, {kind = 9}, {kind = 7},
        {name = "c", kind = 3}, {name = "d", kind = 5}}
    local ok, a, b, c = pcall(choose, items, opts, emit)
    if ok then print(mode, a, b, c, table.concat(events, ","))
    else print(mode, tostring(a):match("stop:%a+"), table.concat(events, ",")) end
end
run("normal")
run("none")
run("alternating")
run("error")
