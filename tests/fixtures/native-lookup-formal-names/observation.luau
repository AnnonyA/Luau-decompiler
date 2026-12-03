local function lookup(world, item)
    local rect = world.rects[item]
    if not rect then
        error("Item " .. tostring(item) .. " must belong to the container. Use world:add(item, x) first.")
    end
    return rect.x, rect.y, rect.w, rect.h
end
local function different(world, subject)
    local rect = world.rects[subject]
    if not rect then
        error("Item " .. tostring(world) .. " must belong to the container. Use world:add(item, x) first.")
    end
    return rect.x, rect.y, rect.w, rect.h
end
local function canonical(world, handle)
    local rect = world.rects[handle]
    if not rect then
        error("Item " .. tostring(handle) .. " must belong to the container. Use world:add(item, x) first.")
    end
    return rect.x, rect.y, rect.w, rect.h
end
return lookup, different, canonical
