local function build(flag)
    if flag then
        local result = make("server")
        result.mark = "server"
        return result
    end
    local result = make("client")
    validate(result)
    return result
end
return build
