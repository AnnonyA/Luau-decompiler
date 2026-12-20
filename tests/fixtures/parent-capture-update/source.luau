local cell = -2.5
local function before()
    return cell
end
cell = cell // -100
local function replace(next)
    cell = next
    return nil, cell
end
local first = before()
local hole, updated = replace(8)
print(first, before(), hole == nil, updated, cell)
return before(), cell
