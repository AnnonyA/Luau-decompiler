print(type(debug.info(1, "s")))
local function Copy(t, deep)
    if not deep then
        return (table.clone(t))
    end
    local function descend(t)
        local result = table.clone(t)
        for k, value in result do
            if type(value) == "table" then
                result[k] = descend(value)
            end
        end
        return result
    end
    return (descend(t))
end

local function replace(t, item)
    t[1] = Copy(item, true)
    t[2] = Copy(item, false)
end

local function Map(t, transformer)
    local mapped = {}
    for i, x in t do
        mapped[i] = transformer(x)
    end
    return mapped
end

local function Flatten(t, depth)
    local max = if type(depth) == "number" then depth else 1
    local out = table.create(#t)
    local function scan(list, d)
        for _, x in list do
            if type(x) == "table" and d < max then
                scan(x, d + 1)
            else
                table.insert(out, x)
            end
        end
    end
    scan(t, 0)
    return out
end

local function FlatMap(t, fn)
    return Flatten(Map(t, fn))
end

local functions = {replace, FlatMap}
local replaceFn = rawget(functions, 1)
local flatMapFn = rawget(functions, 2)
local source = {{3, 4}}
local copies = {}
replaceFn(copies, source)
copies[1][1][1] = 99
print(source[1][1], copies[1][1][1], copies[2][1] == source[1])
print(table.concat(flatMapFn({4, 5}, function(x) return {x, x + 10} end), ","))
