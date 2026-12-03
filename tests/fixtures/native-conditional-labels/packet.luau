local function read(input, observe)
	local auditPayload = if typeof(input) == "table" then input else nil
	if auditPayload ~= nil then
		observe(auditPayload.label)
	end
	return auditPayload
end
return read
