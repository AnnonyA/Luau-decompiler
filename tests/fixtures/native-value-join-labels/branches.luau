local function selectValues(p, q, r)
    local choice = p and q or r
    local fallback = p and (q or r)
    return choice, fallback, choice, fallback, nil
end

local function update(p, q, r)
    local signal = r
    local function snapshot() return signal end
    if p then signal = q end
    return snapshot(), signal
end

print(select('#', selectValues(true, false, nil)), selectValues(true, false, nil))
print(selectValues(false, 'left', 'right'))
print(selectValues(true, 0, 'right'))
print(update(true, 'new', 'old'))
print(update(false, 'new', 'old'))
