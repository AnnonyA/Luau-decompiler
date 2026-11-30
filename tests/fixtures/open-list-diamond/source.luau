local function supply()
    return nil, 7, 9
end

local function show(flag)
    local box = { mark = "kept", if flag then "yes" else "no", supply() }
    print(box.mark, box[1], box[2], box[3], box[4])
end
show(false)
show(true)
