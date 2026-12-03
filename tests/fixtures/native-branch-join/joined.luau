local function build(flag)
    local result
    if flag then
        result = make("server")
        result.mark = "server"
    else
        result = make("client")
        validate(result)
    end
    return result
end
return build
