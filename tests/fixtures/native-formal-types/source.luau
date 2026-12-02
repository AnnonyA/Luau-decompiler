type Other = { payload: string }
local object = {}
function object:read(at: number?, active: boolean, other: Other)
    return self[at or 1], active, other.payload
end
local function index(first: string, count: number)
    return string.sub(first, count)
end
object.index = index
return object
