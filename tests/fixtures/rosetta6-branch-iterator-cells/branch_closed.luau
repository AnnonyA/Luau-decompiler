local function run(flag)
    local saved
    local live = 30
    if flag then
        local temporary = live + 1
        saved = function(x) temporary += x return temporary end
        live += 100
    else
        local temporary = live - 1
        saved = function(x) temporary -= x return temporary end
        live -= 100
    end
    return function() return live end, saved
end
local a,b = run(true)
local c,d = run(false)
print(a(), b(2), c(), d(2), b(3), d(3), a(),c())
