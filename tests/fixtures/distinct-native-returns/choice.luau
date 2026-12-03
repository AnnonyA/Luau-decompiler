local function select(x,a,b,c)
    return if x == false then a elseif x then b else c
end
return select
