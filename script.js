
    const homeScreen = document.querySelector('#home-screen');
    const plannerScreen = document.querySelector('#planner-screen');
    const form = document.querySelector('#meal-form');
    const statusMessage = document.querySelector('#form-status');
    const locationInput = document.querySelector('#location');
    const nutritionFields = [...form.querySelectorAll('[data-nutrition]')];
    let coordinates = null;

    function validateNutritionGoals() {
      const goals = Object.fromEntries(nutritionFields.map((field) => [field.name, Number(field.value)]));
      const calories = goals.protein * 4 + goals.carbs * 4 + goals.fat * 9;
      let message = '';
      if (goals.fiber > goals.carbs) {
        message = 'Fiber cannot be greater than carbohydrates.';
      } else if (calories < 250 || calories > 1000) {
        message = 'Nutrition goals must total between 250 and 1,000 calories.';
      }
      for (const field of nutritionFields) field.setCustomValidity(message);
      return message;
    }

    nutritionFields.forEach((field) => field.addEventListener('input', validateNutritionGoals));
    locationInput.addEventListener('input', () => { coordinates = null; });

    async function fetchJsonWithTimeout(url, options, timeoutMs, timeoutMessage) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        return { ok: response.ok, data: response.ok ? await response.json() : null };
      } catch (error) {
        if (controller.signal.aborted) {
          const timeoutError = new Error(timeoutMessage);
          timeoutError.name = 'TimeoutError';
          throw timeoutError;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }

    function showPlanner(show) {
      homeScreen.classList.toggle('active', !show);
      plannerScreen.classList.toggle('active', show);
      homeScreen.hidden = show;
      plannerScreen.hidden = !show;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    document.querySelector('#start-button').addEventListener('click', () => showPlanner(true));
    document.querySelector('#back-button').addEventListener('click', () => showPlanner(false));

    document.querySelector('#use-location').addEventListener('click', () => {
      if (!navigator.geolocation) {
        statusMessage.textContent = 'Location sharing is not available in this browser. Enter a city or ZIP code instead.';
        statusMessage.classList.add('error');
        return;
      }
      statusMessage.classList.remove('error');
      statusMessage.textContent = 'Requesting your location…';
      navigator.geolocation.getCurrentPosition(async ({ coords }) => {
        coordinates = { lat: coords.latitude, lon: coords.longitude };
        document.querySelector('#location').value = `${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}`;
        statusMessage.textContent = 'Location added. Tap Find my meal when you’re ready.';
        try {
          const query = new URLSearchParams({ format: 'jsonv2', lat: coords.latitude, lon: coords.longitude, zoom: '14' });
          const response = await fetchJsonWithTimeout(
            `https://nominatim.openstreetmap.org/reverse?${query}`,
            {},
            8000,
            'Address lookup took too long.'
          );
          if (response.ok) {
            const address = response.data.address || {};
            const placeName = address.suburb || address.neighbourhood || address.city || address.town || address.village;
            if (placeName && coordinates?.lat === coords.latitude && coordinates?.lon === coords.longitude) {
              document.querySelector('#location').value = placeName;
            }
          }
        } catch { /* Coordinates remain available even if reverse geocoding is unavailable. */ }
      }, (error) => {
        statusMessage.classList.add('error');
        statusMessage.textContent = error.code === 1 ? 'Location permission was denied. Enter a city or ZIP code instead.' : 'Could not get your location. Enter a city or ZIP code instead.';
      }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
    });

    async function geocodeLocation(location) {
      const coordinateMatch = location.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (coordinateMatch) {
        const point = { lat: Number(coordinateMatch[1]), lon: Number(coordinateMatch[2]) };
        if (point.lat < -90 || point.lat > 90 || point.lon < -180 || point.lon > 180) {
          throw new Error('Enter valid coordinates, a city, neighborhood, or ZIP code.');
        }
        return point;
      }
      const query = new URLSearchParams({ format: 'jsonv2', q: location, limit: '1' });
      let response;
      try {
        response = await fetchJsonWithTimeout(
          `https://nominatim.openstreetmap.org/search?${query}`,
          {},
          8000,
          'Location search took too long. Check your connection or try again.'
        );
      } catch (error) {
        if (error.name === 'TimeoutError') throw error;
        throw new Error('Location search is temporarily unavailable. Check your connection and try again.');
      }
      if (!response.ok) throw new Error('Location search is temporarily unavailable. Try again or use a nearby city.');
      const matches = response.data;
      if (!matches.length) throw new Error('We couldn’t find that location. Try a city, neighborhood, or ZIP code.');
      const point = { lat: Number(matches[0].lat), lon: Number(matches[0].lon) };
      if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon) || point.lat < -90 || point.lat > 90 || point.lon < -180 || point.lon > 180) {
        throw new Error('We couldn’t find valid coordinates for that location. Try another place.');
      }
      return point;
    }

    async function findNearbyPlaces(point) {
      const query = `[out:json][timeout:25];(node[amenity~"restaurant|cafe|fast_food|food_court"][name](around:5000,${point.lat},${point.lon});way[amenity~"restaurant|cafe|fast_food|food_court"][name](around:5000,${point.lat},${point.lon}););out center tags 80;`;
      const endpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
      let data;
      const deadline = Date.now() + 12000;
      for (const endpoint of endpoints) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          const response = await fetchJsonWithTimeout(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: `data=${encodeURIComponent(query)}`
          }, Math.min(8000, remaining), 'Nearby search timed out.');
          if (!response.ok) continue;
          if (!Array.isArray(response.data.elements)) continue;
          data = response.data;
          break;
        } catch { /* Try the next public Overpass endpoint. */ }
      }
      if (!data) throw new Error('Nearby search timed out or is temporarily unavailable.');

      const addressFor = (tags) => {
        const fullAddress = String(tags['addr:full'] || '').trim();
        if (fullAddress) return fullAddress;
        const street = tags['addr:street'] || tags['addr:place'];
        if (!street) return 'Street address not listed in OpenStreetMap';
        return [
          [tags['addr:housenumber'], street].filter(Boolean).join(' '),
          tags['addr:city'] || tags['addr:town'] || tags['addr:village'] || tags['addr:suburb'],
          tags['addr:state'],
          tags['addr:postcode']
        ].filter(Boolean).join(', ');
      };

      return data.elements.map((place) => {
        const lat = Number(place.lat ?? place.center?.lat);
        const lon = Number(place.lon ?? place.center?.lon);
        const tags = place.tags || {};
        const name = String(tags.name || '').trim();
        const address = addressFor(tags);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || !name) return null;
        return { name, address, type: tags.cuisine?.replaceAll(';', ', ') || tags.amenity?.replaceAll('_', ' ') || 'Restaurant', distance: distanceKm(point.lat, point.lon, lat, lon) };
      }).filter(Boolean).sort((a, b) => a.distance - b.distance).slice(0, 5);
    }

    function distanceKm(lat1, lon1, lat2, lon2) {
      const radians = (degrees) => degrees * Math.PI / 180;
      const dLat = radians(lat2 - lat1);
      const dLon = radians(lon2 - lon1);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
      return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    const mealIdeas = {
      omnivore: {
        name: 'Chicken, rice & greens bowl',
        ingredients: [
          { name: 'Grilled chicken breast', amount: 120, unit: 'g' },
          { name: 'Cooked brown rice', amount: 150, unit: 'g' },
          { name: 'Black beans, rinsed', amount: 60, unit: 'g' },
          { name: 'Baby spinach', amount: 40, unit: 'g' },
          { name: 'Cherry tomatoes, halved', amount: 50, unit: 'g' },
          { name: 'Plain Greek yogurt', amount: 25, unit: 'g' },
          { name: 'Lime juice', amount: 10, unit: 'ml' },
          { name: 'Olive oil', amount: 5, unit: 'ml' },
          { name: 'Ground cumin', amount: 1, unit: 'g' }
        ],
        protein: 38, carbs: 54, fat: 16, fiber: 12, price: 8.5
      },
      vegetarian: {
        name: 'Crispy tofu grain bowl',
        ingredients: [
          { name: 'Extra-firm tofu', amount: 150, unit: 'g' },
          { name: 'Cooked brown rice', amount: 140, unit: 'g' },
          { name: 'Shelled edamame', amount: 60, unit: 'g' },
          { name: 'Shredded red cabbage', amount: 40, unit: 'g' },
          { name: 'Cucumber, diced', amount: 50, unit: 'g' },
          { name: 'Soy sauce', amount: 10, unit: 'ml' },
          { name: 'Lime juice', amount: 10, unit: 'ml' },
          { name: 'Sesame oil', amount: 5, unit: 'ml' },
          { name: 'Sesame seeds', amount: 3, unit: 'g' }
        ],
        protein: 30, carbs: 57, fat: 18, fiber: 13, price: 7.5
      },
      vegan: {
        name: 'Lentil & roasted veg bowl',
        ingredients: [
          { name: 'Cooked green lentils', amount: 150, unit: 'g' },
          { name: 'Roasted sweet potato', amount: 100, unit: 'g' },
          { name: 'Cooked brown rice', amount: 100, unit: 'g' },
          { name: 'Red bell pepper, sliced', amount: 50, unit: 'g' },
          { name: 'Kale, chopped', amount: 30, unit: 'g' },
          { name: 'Tahini', amount: 12, unit: 'g' },
          { name: 'Lemon juice', amount: 10, unit: 'ml' },
          { name: 'Olive oil', amount: 5, unit: 'ml' }
        ],
        protein: 25, carbs: 61, fat: 17, fiber: 17, price: 6.5
      },
      pescatarian: {
        name: 'Salmon & greens plate',
        ingredients: [
          { name: 'Baked salmon fillet', amount: 120, unit: 'g' },
          { name: 'Cooked brown rice', amount: 130, unit: 'g' },
          { name: 'Roasted asparagus', amount: 80, unit: 'g' },
          { name: 'Arugula', amount: 30, unit: 'g' },
          { name: 'Plain Greek yogurt', amount: 20, unit: 'g' },
          { name: 'Lemon juice', amount: 10, unit: 'ml' },
          { name: 'Olive oil', amount: 5, unit: 'ml' },
          { name: 'Fresh dill, chopped', amount: 2, unit: 'g' }
        ],
        protein: 35, carbs: 48, fat: 19, fiber: 9, price: 10.5
      }
    };

    function renderMeal(goals, budget, foodType) {
      const meal = { ...mealIdeas[foodType] };
      const scale = Math.min(1.45, Math.max(.7, Math.min(
        goals.protein ? goals.protein / meal.protein : 1,
        goals.carbs ? goals.carbs / meal.carbs : 1,
        goals.fat ? goals.fat / meal.fat : 1,
        goals.fiber ? goals.fiber / meal.fiber : 1
      )));
      const costScale = Math.min(1, budget / (meal.price * scale));
      const portion = scale * costScale;
      const estimate = (value) => Math.round(value * portion);
      const finalCost = Math.min(budget, meal.price * portion);
      document.querySelector('#meal-name').textContent = meal.name;
      const ingredientList = document.querySelector('#meal-ingredients');
      ingredientList.replaceChildren();
      for (const ingredient of meal.ingredients) {
        const item = document.createElement('li');
        const amount = Math.round(ingredient.amount * portion * 10) / 10;
        item.textContent = `${ingredient.name} — ${amount} ${ingredient.unit}`;
        ingredientList.append(item);
      }
      document.querySelector('#nutrition-row').innerHTML = [
        ['Protein', estimate(meal.protein)], ['Carbs', estimate(meal.carbs)], ['Fat', estimate(meal.fat)], ['Fiber', estimate(meal.fiber)]
      ].map(([label, amount]) => `<div class="nutrition-cell"><strong>${amount}g</strong><span>${label}</span></div>`).join('');
      document.querySelector('#meal-portion').textContent = `${portion.toFixed(2)}x serving`;
      document.querySelector('#meal-cost').textContent = `~$${finalCost.toFixed(2)} estimated ingredients`;
      document.querySelector('#meal-type').textContent = `${foodType[0].toUpperCase()}${foodType.slice(1)} idea`;
      document.querySelector('#meal-result').classList.add('visible');
    }

    function renderPlaces(places) {
      const list = document.querySelector('#place-list');
      list.replaceChildren();
      if (!places.length) {
        const item = document.createElement('li');
        item.className = 'result-card';
        item.innerHTML = '<p>No nearby places with both a name and street address were listed in OpenStreetMap. Try a broader location; your meal idea is still below.</p>';
        list.append(item);
      } else {
        for (const place of places) {
          const item = document.createElement('li');
          item.className = 'place-item';
          const details = document.createElement('div');
          const name = document.createElement('strong');
          const kind = document.createElement('span');
          const address = document.createElement('span');
          const distance = document.createElement('span');
          name.textContent = place.name;
          kind.className = 'place-type';
          kind.textContent = place.type;
          address.className = 'place-address';
          address.textContent = place.address;
          distance.className = 'place-distance';
          distance.textContent = place.distance < 1 ? `${Math.round(place.distance * 1000)} m` : `${place.distance.toFixed(1)} km`;
          details.append(name, kind, address);
          item.append(details, distance);
          list.append(item);
        }
      }
      document.querySelector('#places-area').hidden = false;
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const location = String(data.get('location') || '').trim();
      const budget = Number(data.get('budget'));
      const foodType = String(data.get('foodType'));
      if (!form.checkValidity()) {
        form.reportValidity();
        return;
      }
      const nutritionError = validateNutritionGoals();
      if (nutritionError) {
        statusMessage.classList.add('error');
        statusMessage.textContent = nutritionError;
        return;
      }
      if (!location || !Number.isFinite(budget) || budget < 10 || budget > 100) {
        statusMessage.classList.add('error');
        statusMessage.textContent = 'Enter a location and a meal budget between $10 and $100.';
        return;
      }
      const goals = Object.fromEntries(nutritionFields.map((field) => [field.name, Number(data.get(field.name))]));
      const button = document.querySelector('#find-button');
      button.disabled = true;
      button.textContent = 'Finding nearby…';
      statusMessage.classList.remove('error');
      statusMessage.textContent = 'Looking up your location and nearby places…';
      document.querySelector('#empty-result').hidden = true;
      document.querySelector('#meal-result').classList.remove('visible');
      try {
        statusMessage.textContent = 'Finding your location…';
        const point = coordinates || await geocodeLocation(location);
        coordinates = point;
        renderMeal(goals, budget, foodType);
        try {
          statusMessage.textContent = 'Searching nearby restaurants…';
          const places = await findNearbyPlaces(point);
          renderPlaces(places);
          statusMessage.textContent = places.length ? `Found ${places.length} nearby named places; addresses are shown when listed in OpenStreetMap. Your meal idea is ready.` : 'No named nearby places were listed in OpenStreetMap; your meal idea is ready.';
        } catch (error) {
          document.querySelector('#places-area').hidden = true;
          statusMessage.textContent = `${error.message} Your meal idea is ready.`;
        }
      } catch (error) {
        document.querySelector('#empty-result').hidden = false;
        statusMessage.classList.add('error');
        statusMessage.textContent = error.message || 'Something went wrong. Please try again.';
      } finally {
        button.disabled = false;
        button.innerHTML = 'Find my meal <span class="button-arrow" aria-hidden="true">→</span>';
      }
    });
  