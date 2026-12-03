local captured = 7 ^ 0.25
local function run(p, text, div)
    text = "-3.5"
    local tiny = 1e-7
    for i = 1, math.min(#("10" .. "{braces}"), 4) do
        if not (4294967296 > 100) or tiny ~= 1 then break end
        print("not called", p, -div)
        local function bump(x) captured += x return captured end
        for j = 1, 3 do
            if j % 2 == 0 then bump(j) else captured -= 2 end
            if captured > 1e6 then break end
        end
        print("still not called", captured, bump(2))
    end
    return text
end
print(#run(true, "[[", 1e99), captured)
