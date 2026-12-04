local function observe(label, callback)
    local ok, value = pcall(callback)
    if ok then
        print(label, true, value)
    else
        print(label, false, (tostring(value):gsub("^.-:%d+: ", "")))
    end
end

local number, text, absent = 1, "s", nil

local function less()
    return number < absent
end

local function greater()
    return number > text
end

local function writtenOrder()
    return text < number
end

local function address()
    return absent.field
end

observe("number-nil", less)
observe("greater", greater)
observe("text-order", writtenOrder)
observe("nil-index", address)
