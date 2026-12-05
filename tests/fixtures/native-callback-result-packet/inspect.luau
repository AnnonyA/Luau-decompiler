print(type(debug.info(1, "s")))
local function collect(text)
    text = text or ""
    local result = {}
    local count = 0
    text:gsub("(%a+)", function(word)
        count += 1
        result[count] = word
    end)
    return result
end

local function compare(a, b)
    return table.concat(a, ",") .. ":" .. table.concat(b, "+")
end

local function pair(left, right)
    return compare(collect(left), collect(right))
end

local methods = { pair = pair }
local run = rawget(methods, "pair")
print(run("hello 13world", "other sequence"))
print(run(nil, "abc 123 def"))
print(run(false, "xyz"))
