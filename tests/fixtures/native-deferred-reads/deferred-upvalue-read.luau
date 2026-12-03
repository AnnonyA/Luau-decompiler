local captured = -27
local function bump(delta)
    captured += delta
    return captured
end
local function observe(callback)
    print(captured, ("v=%g"):format(callback(3)), captured)
end
observe(bump)
observe(bump)
