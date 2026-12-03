local function shared(self, fresh, edit, pending, merge)
    local final
    if edit ~= nil or fresh ~= self.props then
        final = if pending == nil then edit or self.state else merge(pending, edit)
        local derived = self:derive(fresh, final)
        if derived ~= nil then final = merge({}, final, derived) end
        edit = nil
    else
        final = pending
    end
    return final,edit
end
local function separate(self, fresh, edit, pending, merge)
    local final
    if edit ~= nil then
        final = if pending == nil then edit or self.state else merge(pending, edit)
        local derived = self:derive(fresh, final)
        if derived ~= nil then final = merge({}, final, derived) end
        edit = nil
    elseif fresh ~= self.props then
        final = if pending == nil then edit or self.state else merge(pending, edit)
        local derived = self:derive(fresh, final)
        if derived ~= nil then final = merge({}, final, derived) end
        edit = nil
    else
        final = pending
    end
    return final,edit
end
return shared,separate
