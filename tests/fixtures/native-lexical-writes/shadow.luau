local function update(from, edit, flag)
    local message = from()
    if flag then message = edit(message) end
    local function old() return message end
    local message = message:swap()
    message = message:again()
    return message, nil, old(), nil
end
return update
