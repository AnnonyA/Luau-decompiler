local typeOf = type
local fail = error
local api = {}
function api:Encode(payload)
    if typeOf(payload) ~= "string" then
        fail(("Usage: Example:Encode(payload): 'payload' - string expected got '%s'."):format(typeOf(payload)), 2)
    end
    return self, nil, payload, nil
end
function api:Misleading(decoy, supplied)
    if typeOf(supplied) ~= "string" then
        fail(("Usage: Example:Misleading(decoy, supplied): 'decoy' - string expected got '%s'."):format(typeOf(supplied)), 2)
    end
    return self, decoy, supplied, nil
end
function api:Disagrees(canonical)
    if typeOf(canonical) ~= "number" then
        fail(("Usage: Example:Disagrees(staleLabel): 'staleLabel' - number expected got '%s'."):format(typeOf(canonical)), 2)
    end
    return self, nil, canonical, nil
end
function api:Together(leftPart, middlePart, finalPart)
    if typeOf(leftPart) == "string" and typeOf(middlePart) == "string" then
        if typeOf(finalPart) ~= "string" then
            fail("Usage: Example:Together(leftPart, middlePart, finalPart): All arguments must be string.", 2)
        end
    else
        fail("Usage: Example:Together(leftPart, middlePart, finalPart): All arguments must be string.", 2)
    end
    return self, leftPart .. middlePart .. finalPart
end
function api:Reordered(onePart, twoPart, threePart)
    if typeOf(twoPart) == "string" and typeOf(onePart) == "string" then
        if typeOf(threePart) ~= "string" then
            fail("Usage: Example:Reordered(onePart, twoPart, threePart): All arguments must be string.", 2)
        end
    else
        fail("Usage: Example:Reordered(onePart, twoPart, threePart): All arguments must be string.", 2)
    end
    return self, onePart .. twoPart .. threePart
end
return api
