local function classify(x)
    local tag = typeof(x)
    if tag == "table" then
        local x = x :: {kind: unknown?}
        if typeof(x.kind) == "string" then
            return x.kind
        end
    end
    return tag
end
return classify
