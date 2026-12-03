local function shared(source, receiver, target)
    for _, item in source:GetChildren() do
        if not item:IsA("first") and not item:IsA("second") then continue end
        target[item.Name] = receiver:Mark(item.Name)
    end
end
local function separate(source, receiver, target)
    for _, item in source:GetChildren() do
        if item:IsA("first") then
            target[item.Name] = receiver:Mark(item.Name)
        elseif item:IsA("second") then
            target[item.Name] = receiver:Mark(item.Name)
        end
    end
end
return shared, separate
