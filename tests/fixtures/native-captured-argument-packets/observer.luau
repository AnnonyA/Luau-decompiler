local mt = {
    __add = function(left, right)
        print(debug.info(2, "n") == "inc", right)
        return left
    end,
    __tostring = function()
        return "cell"
    end,
}
local count = setmetatable({}, mt)
local function inc()
    count += 4
    return count
end
print(count, inc(), count)
print(select(2, count, inc(), count))
local list = { count, inc(), count }
print(list[1], list[2], list[3])
