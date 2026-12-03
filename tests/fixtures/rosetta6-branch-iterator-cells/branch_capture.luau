local function run(flag)
    local shared = 101
    local calls = {}
    if flag then
        shared = string.len(tostring(math.min(shared, -0)))
        for i = 1, 2 do
            local n = i * 4
            calls[i] = function()
                shared += n
                n += 1
                return shared, n
            end
            shared += 0.5
        end
        print(calls[1](), calls[2](), shared)
        shared ^= -1
        for i = 1, 2 do
            local n = -i
            calls[i+2] = function()
                shared += n
                return shared
            end
            shared += 2
        end
        print(calls[3](), calls[4](), shared)
    else
        local function bump(x) shared += x return shared end
        for i = 1, 4 do
            if i % 2 == 0 then bump(i) else shared -= 4 end
        end
        print(shared, bump(4))
    end
    print("join", shared)
    return calls
end
local a = run(true)
run(false)
print(a[1](), a[3]())
