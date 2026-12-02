local function weighted(value)
    return value * 3 + 7
end

local function score(choose)
    local selected = if choose() then 3 else 6
    return weighted(selected)
end

local calls = 0
local function choose()
    calls += 1
    return calls == 1
end

print(score(choose), score(choose), calls)
return weighted
