local function everyOther(values, cursor)
    cursor += 2
    if cursor <= #values then
        return cursor, values[cursor]
    end
end

local list = { "a", "b", "c", "d", "e" }
for i, v in everyOther, list, -1 do
    print(i, v)
end

local sorted = { 10, 20, 30 }
for i, v in next, sorted do
    print(i, v)
end

-- The table here is a genuine temporary; there is no source local.
for i, v in ipairs({ 40, 50 }) do
    print(i, v)
end
