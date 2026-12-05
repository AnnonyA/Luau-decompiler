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
    local a = collect(left)
    right = right or ""
    local digits = {}
    local index = 0
    right:gsub("(%d+)", function(word)
        index += 1
        digits[index] = word
    end)
    return compare(a, digits)
end

local methods = { pair = pair }
local run = rawget(methods, "pair")
print(run("hello 13world", "other 23 sequence"))
print(run(nil, "abc 123 def"))
print(run(false, "xyz"))
