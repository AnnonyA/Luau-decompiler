local classify, iterate = type, pairs
local function validate(enabled, configs)
    if enabled then
        local kind = classify(configs)
        if kind ~= "nil" and kind ~= "table" then
            return false, ("'configs' - nil or table expected got '%s'."):format(classify(configs))
        end
        if kind ~= "table" then
            return true, ""
        end
        for key, value in iterate(configs) do
            if key ~= "mode" then
                return false, ("'configs' - unsupported table key in the configs: '%s'."):format(key)
            end
        end
    end
    return true, ""
end
local function independent(enabled, settings, different)
    if enabled then
        local kind = classify(settings)
        if kind ~= "nil" and kind ~= "table" then
            return false, ("'subject' - nil or table expected got '%s'."):format(classify(settings))
        end
        if kind ~= "table" then
            return true, ""
        end
        for key, value in iterate(different) do
            if key ~= "mode" then
                return false, ("'subject' - unsupported table key in the subject: '%s'."):format(key)
            end
        end
    end
    return true, ""
end
return validate, independent
