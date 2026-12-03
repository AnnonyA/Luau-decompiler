local value, emit = ...
local first = { value }
local second = {}
local function view()
    return first, nil, second, nil
end
local count = 0
repeat
    for _, item in first do
        table.insert(second, item)
    end
    local saved = second
    second = first
    emit(view)
    first = saved
    table.clear(second)
    count += 1
until count >= 2
return view, first, nil, second
