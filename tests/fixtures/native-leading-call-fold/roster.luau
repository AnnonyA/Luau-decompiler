local function positive(transform)
    local list = { 2, 3, 4 }
    observe(transform(list)).result.emit("first")
    observe(nil, 12, nil).result.emit("second")
end
local function negative(transform)
    local saved = observe
    local list = { 2, 3, transform() }
    saved(list, nil, 13).result.emit("saved")
end
return positive, negative
