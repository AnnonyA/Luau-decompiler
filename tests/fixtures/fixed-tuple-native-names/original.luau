local function run(get, consume)
    local success, hole, payload, tail = get("outer")
    if success then
        local success, hole, payload, tail = get("inner")
        consume(success, hole, payload, tail)
    end
    return success, hole, payload, tail
end
return run
