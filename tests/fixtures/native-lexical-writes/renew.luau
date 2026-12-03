local function update(from, edit, flag)
    local message = from()
    if flag then message = edit(message) end
    message = message:swap()
    message = message:again()
    return message, nil, message, nil
end
return update
