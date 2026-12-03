local function configure()
    local current
    local function setProvider(value)
        current = value
    end
    local function guard(value)
        if current == nil then
            return
        end
        current.sink(value)
    end
    local function shared(value)
        if current ~= nil then
            current.sink(value)
        end
    end
    local function explicitNil(value)
        if current == nil then
            return nil
        end
        current.sink(value)
    end
    return setProvider, guard, shared, explicitNil
end
return configure
