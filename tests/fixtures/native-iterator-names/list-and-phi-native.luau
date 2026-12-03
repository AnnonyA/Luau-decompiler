local container = { "abc", 4, "de", 8 }
local nextContainer = { "late", 7, "tail" }
local numbers, chars = 0, 0
for sourceIndex, entryValue in container do
    if type(entryValue) == "number" then
        numbers += entryValue
    else
        chars += #entryValue
    end
end
return container, nil, numbers, chars, nextContainer[1], nextContainer[2], #container, container[2], nil
