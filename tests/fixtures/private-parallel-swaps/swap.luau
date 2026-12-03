local value, emit = ...
local first = { value }
local second = {}
local count = 0
repeat
    for _, item in first do
        table.insert(second, item)
    end
    first, second = second, first
    emit(first, nil, second, nil)
    table.clear(second)
    count += 1
until count >= 2
return first, nil, second, nil
