local function classify(x)
    local tag = typeof(x)
    if tag == "table" and
        typeof(x.kind) == "string" then
        return x.kind
    end
    return tag
end
return classify
