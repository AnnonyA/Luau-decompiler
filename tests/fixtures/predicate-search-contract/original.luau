local function findMatch(array, predicate, from)
    local length = #array
    if type(from) == "number" then
        if from < 1 then from = length + from end
    else
        from = 1
    end
    for index = from, length do
        if predicate(array[index], index, array) then return index end
    end
end
return findMatch
