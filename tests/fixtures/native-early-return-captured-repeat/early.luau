local function build(exit)
    local out = {}
    local n = 0
    repeat
        local r = n * 2
        out[#out+1] = function(add)
            r += add or 1
            return r
        end
        n += 1
        if exit(n) then return end
        n += 1
    until r >= 4 and (function()
        r += 1000
        return true
    end)()
    return out
end
return build
