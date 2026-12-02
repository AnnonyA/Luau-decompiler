local function collect(eventToken, optionalCallback, ...)
  print(eventToken)
  return eventToken, nil, ...
end
return collect
