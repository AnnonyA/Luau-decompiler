local MESSAGE = "%s <%d>"

local function getArguments(flag)
    print("arguments", flag)
    if flag then
        return "open", 7, nil
    end
    return "closed", 11, nil
end

local function formatChoice(condition, args)
    if condition then
        return string.format(MESSAGE, args(condition))
    end
    return string.format(MESSAGE, "fixed", 10)
end

print(formatChoice(true, getArguments))
MESSAGE = "%s [%d]"
print(formatChoice(false, getArguments))
