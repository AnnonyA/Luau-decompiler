local function playerLabel(name: string, displayName: string): string
    if displayName == name then
        return name
    end

    return `{displayName} (@{name})`
end

local roster = {
    { name = "ada", displayName = "Ada" },
    { name = "lin", displayName = "lin" },
}

local labels = {}
for index, player in ipairs(roster) do
    labels[index] = playerLabel(player.name, player.displayName)
end

print(table.concat(labels, " | "))
