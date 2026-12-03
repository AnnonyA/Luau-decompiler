local calls = {}
local cell = 11
local function touch()
    table.insert(calls, "before")
    return cell
end
local function write()
    cell += 5
    table.insert(calls, "after")
    return cell, nil, cell + 1, nil
end
local packed = { fixed = cell, touch(), write() }
print(packed.fixed, packed[1], packed[2], packed[3], packed[4], packed[5], cell, table.concat(calls,","))
