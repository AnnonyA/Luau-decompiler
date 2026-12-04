local MESSAGE = "%s <%d>"

local function getArguments(flag)
    print("arguments", flag)
    if flag then
        return "open", 7, nil
    end
    return "closed", 11, nil
end

local function formatChoice(condition, args)
    print("%s <%d>")
    if condition then
        return string.format(MESSAGE, args(condition))
    end
    return string.format(MESSAGE, "fixed", 10)
end

print(formatChoice(true, getArguments))
print(formatChoice(false, getArguments))
