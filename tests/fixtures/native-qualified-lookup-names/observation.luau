local function getObjectByName(owner, name)
    local object = owner.objects[name]
    if not object then
        error(("Unknown object: %s (%s)"):format(name, type(name)))
    end
    return object
end
local function getResourceByName(owner, selector)
    local resource = owner.resources[selector]
    if not resource then
        error(("Unknown resource: %s (%s)"):format(selector, type(owner)))
    end
    return resource
end
local function getCommandByName(owner, handle)
    local command = owner.commands[handle]
    if not command then
        error(("Unknown command: %s (%s)"):format(handle, type(handle)))
    end
    return command
end
return getObjectByName, getResourceByName, getCommandByName
