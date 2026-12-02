local Class = {}
function Class.new(parent)
    assert(parent:IsA("Folder"))
    local self = setmetatable({}, Class)
    self.tag = "constructed"
    self.parent = parent
    return self
end
function Class:parentKind()
    return self.parent:IsA("Folder")
end
return Class
