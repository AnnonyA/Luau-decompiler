local function probe(initial, fail)
    local flag = initial
    local seen = 0
    local token = {}
    local object = setmetatable({}, {
        __index = function(_, key)
            seen += 1
            flag = not flag
            if fail then error(token, 0) end
            return key
        end,
    })
    local ok, result = pcall(function()
        if flag then
            return object.answer1
        end
        return object.answer1
    end)
    print(ok, if ok then result else rawequal(result, token), flag, seen)
end
probe(false, false)
probe(true, false)
probe(false, true)
probe(true, true)
