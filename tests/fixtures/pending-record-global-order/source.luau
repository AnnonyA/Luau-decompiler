local function late()
    local base = { label = "base", value = source }
    local pair = { label = "pair", item = base }
    sink(project(pair), project(pair))
end

local function early()
    local publish = sink
    local base = { label = "base", value = source }
    local pair = { label = "pair", item = base }
    publish(project(pair), project(pair))
end

local function run(callback)
    local events = {}
    setfenv(callback, setmetatable({}, {
        __index = function(_, key)
            table.insert(events, key)
            if key == "source" then return #events end
            if key == "project" then return function(box) return box.item.value end end
            if key == "sink" then return function(a, b)
                table.insert(events, tostring(a) .. ":" .. tostring(b))
            end end
        end
    }))
    callback()
    print(table.concat(events, ","))
end

run(late)
run(early)
