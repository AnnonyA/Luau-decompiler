local function build(key, record)
    return {
        begin = record("begin"),
        [key] = record("first"),
        [key .. "2"] = record("second"),
        "last",
    }
end
return build
