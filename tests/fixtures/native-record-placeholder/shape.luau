local cache = {}
local function read(tag, value)
    return observe("read", tag, value)
end
local function attach(tag)
    local key = cache[tag]
    if key == nil then
        key = {
            name = "sealed",
            kind = "observer",
            phase = "ready",
            apply = function(value)
                return tag, nil, read(tag, value), nil
            end,
        }
        cache[tag] = key
    end
    return key
end
local function separate(tag)
    local x = {name="sealed",kind="observer",phase="ready",apply=nil}
    observe("before",x)
    function x.apply(value) return tag, nil, read(tag, value), nil end
    return x
end
return attach, separate
