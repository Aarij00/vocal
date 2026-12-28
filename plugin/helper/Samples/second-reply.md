This is the second sample, standing in for another tab.

The dashboard was slow because every card ran its own query. I combined the six queries into one, and the page now loads in about 400 milliseconds instead of 2 seconds. Nothing else changed, so the numbers on the cards should match what you saw before.

I did not add a cache. The data changes every few minutes, and a stale number would be worse than a short wait. If the page gets slow again, the next thing to look at is the index on the orders table.
