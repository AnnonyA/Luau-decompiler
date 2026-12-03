local function choose(limit, yes, no)
    for i = 2, limit, 1 do
        return yes, nil
    end
    return no, nil
end
print(choose(4,"entered","skipped"))
print(choose(0,"entered","skipped"))
