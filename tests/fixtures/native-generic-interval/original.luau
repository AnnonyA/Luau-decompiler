local rows = ...
local result = {}
for rowNumber, rowValue in ipairs(rows) do
    print(rowNumber, rowValue)
    result[rowNumber] = rowValue
end
return result
